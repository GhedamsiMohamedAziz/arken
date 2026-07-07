import express, { Express, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { config } from "../config";
import { logger } from "../logger";
import { prisma } from "../prisma";
import { errorHandler, HttpError, validateBody } from "../middleware/error";
import { LLMProvider } from "./provider";
import { AnthropicProvider } from "./anthropic";
import { OpenAIProvider } from "./openai";
import { OllamaProvider } from "./ollama";
import {
  computeCostUsd,
  inferProvider,
  ProviderName,
  ResolvedPricing,
  resolvePricing,
} from "./pricing";
import { resolveRunToken, RunTokenContext } from "./tokens";
import { emit } from "../events/event.service";
import { RunEventType, MeterKind } from "@prisma/client";
import { mountMcpProxy } from "../mcp/proxy";
import { mountOrchestratorDispatch } from "../triggerdev/internal";
import { assertSpendCapNotExceeded, recordUsage } from "../billing/metering";

const MessagesSchema = z.object({
  system: z.string().default(""),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      })
    )
    .min(1),
  model: z.string().min(1),
  maxTokens: z.number().int().positive().max(32_000).default(4_096),
});

function selectProvider(model: string, resolvedProvider?: ProviderName): LLMProvider {
  // Temporary local override — real local inference for every call.
  if (config.LLM_OVERRIDE === "ollama") {
    return new OllamaProvider(config.OLLAMA_BASE_URL, config.OLLAMA_MODEL);
  }

  const providerName = resolvedProvider ?? inferProvider(model);
  if (providerName === "anthropic") {
    if (!config.ANTHROPIC_API_KEY) {
      throw new HttpError(502, "PROVIDER_UNAVAILABLE", "ANTHROPIC_API_KEY is not configured.");
    }
    return new AnthropicProvider(config.ANTHROPIC_API_KEY);
  }
  if (!config.OPENAI_API_KEY) {
    throw new HttpError(502, "PROVIDER_UNAVAILABLE", "OPENAI_API_KEY is not configured.");
  }
  return new OpenAIProvider(config.OPENAI_API_KEY);
}

/* Per-run rate limit: 60 requests / minute (P2). */
const RATE_LIMIT = 60;
const rateWindows = new Map<string, { windowStart: number; count: number }>();

function checkRateLimit(runId: string): void {
  const now = Date.now();
  const entry = rateWindows.get(runId);
  if (!entry || now - entry.windowStart > 60_000) {
    rateWindows.set(runId, { windowStart: now, count: 1 });
    return;
  }
  entry.count += 1;
  if (entry.count > RATE_LIMIT) {
    throw new HttpError(429, "RATE_LIMITED", "Run exceeded 60 LLM requests per minute.");
  }
}

interface GatewayRequest extends Request {
  runCtx?: RunTokenContext;
}

/**
 * Internal LLM gateway — the single choke point for every LLM call.
 * Containers authenticate with a short-lived run token; provider API keys
 * never leave this process. Every provider response writes a CostLog row
 * and accumulates tokens/cost onto the Run.
 */
export function createGatewayApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post(
    "/internal/llm/v1/messages",
    (req: GatewayRequest, res: Response, next) => {
      const header = req.headers.authorization;
      const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
      const ctx = token ? resolveRunToken(token) : null;
      if (!ctx) {
        res.status(401).json({
          error: { code: "UNAUTHORIZED", message: "Invalid or expired run token." },
        });
        return;
      }
      req.runCtx = ctx;
      next();
    },
    validateBody(MessagesSchema),
    async (req: GatewayRequest, res: Response) => {
      const ctx = req.runCtx as RunTokenContext;
      checkRateLimit(ctx.runId);
      // Spend cap gate (402 SPEND_CAP_EXCEEDED) BEFORE the provider is called —
      // no-op unless BILLING_ENFORCE_QUOTAS is on.
      await assertSpendCapNotExceeded(ctx.tenantId);

      const body = req.body as z.infer<typeof MessagesSchema>;

      // Pricing resolution BEFORE the provider is called. Unknown models are
      // never billed $0: with quota enforcement on they are rejected outright;
      // otherwise they are billed at the most expensive known model's rates.
      const isLocalOverride = config.LLM_OVERRIDE === "ollama";
      let pricing: ResolvedPricing | null = null;
      if (!isLocalOverride) {
        pricing = await resolvePricing(body.model);
        if (!pricing.known) {
          if (config.BILLING_ENFORCE_QUOTAS) {
            throw new HttpError(
              422,
              "UNKNOWN_MODEL",
              `Unknown model "${body.model}" — it has no pricing entry. A platform admin must add it to the model catalog first.`
            );
          }
          logger.warn(
            { model: body.model, runId: ctx.runId, billedAs: pricing.billedAs },
            "unknown model — billing at the most expensive known model's rates"
          );
        }
      }

      const provider = selectProvider(body.model, pricing?.provider);

      const llmStartedAt = Date.now();
      const result = await provider.complete({
        system: body.system,
        messages: body.messages,
        model: body.model,
        maxTokens: body.maxTokens,
      });

      const isLocal = provider.name === "ollama";
      const recordedModel = isLocal ? result.model : body.model;
      const costUsd =
        isLocal || !pricing
          ? 0
          : computeCostUsd(pricing, result.inputTokens, result.outputTokens);

      const costDecimal = new Prisma.Decimal(costUsd);
      const [costLogRow] = await prisma.$transaction([
        prisma.costLog.create({
          data: {
            tenantId: ctx.tenantId,
            workspaceId: ctx.workspaceId,
            agentId: ctx.agentId,
            runId: ctx.runId,
            provider: provider.name,
            model: recordedModel,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            costUsd: costDecimal,
          },
        }),
        prisma.run.update({
          where: { id: ctx.runId },
          data: {
            inputTokens: { increment: result.inputTokens },
            outputTokens: { increment: result.outputTokens },
            costUsd: { increment: costDecimal },
          },
        }),
      ]);

      // Billing meter (Phase 2): one usage record per LLM call, keyed to the
      // CostLog row so a retry can never double-count. Never blocks the response.
      await recordUsage({
        tenantId: ctx.tenantId,
        meter: MeterKind.LLM_TOKENS,
        quantity: result.inputTokens + result.outputTokens,
        costUsd,
        idempotencyKey: `costlog:${costLogRow.id}`,
      });

      // Same choke point as the CostLog write → guaranteed LLM_CALL coverage.
      await emit({
        tenantId: ctx.tenantId,
        workspaceId: ctx.workspaceId,
        runId: ctx.runId,
        type: RunEventType.LLM_CALL,
        payload: {
          provider: provider.name,
          model: recordedModel,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd,
          durationMs: Date.now() - llmStartedAt,
        },
      });

      logger.info(
        {
          tenantId: ctx.tenantId,
          workspaceId: ctx.workspaceId,
          runId: ctx.runId,
          model: body.model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd,
        },
        "llm call"
      );

      res.json({
        text: result.text,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        model: result.model,
      });
    }
  );

  // MCP tool proxy + delegation — same internal listener, same trust model.
  mountMcpProxy(app);
  // Trigger.dev → backend orchestration entrypoint.
  mountOrchestratorDispatch(app);

  app.use(errorHandler);
  return app;
}
