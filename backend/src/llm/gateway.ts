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

/** Shared metering: CostLog + Run rollup + billing meter + LLM_CALL event. */
async function meterLlmCall(
  ctx: RunTokenContext,
  args: { model: string; inputTokens: number; outputTokens: number; durationMs: number; pricing: ResolvedPricing | null }
): Promise<void> {
  const costUsd = args.pricing ? computeCostUsd(args.pricing, args.inputTokens, args.outputTokens) : 0;
  const costDecimal = new Prisma.Decimal(costUsd);
  const [costLogRow] = await prisma.$transaction([
    prisma.costLog.create({
      data: {
        tenantId: ctx.tenantId,
        workspaceId: ctx.workspaceId,
        agentId: ctx.agentId,
        runId: ctx.runId,
        provider: "anthropic",
        model: args.model,
        inputTokens: args.inputTokens,
        outputTokens: args.outputTokens,
        costUsd: costDecimal,
      },
    }),
    prisma.run.update({
      where: { id: ctx.runId },
      data: {
        inputTokens: { increment: args.inputTokens },
        outputTokens: { increment: args.outputTokens },
        costUsd: { increment: costDecimal },
      },
    }),
  ]);
  await recordUsage({
    tenantId: ctx.tenantId,
    meter: MeterKind.LLM_TOKENS,
    quantity: args.inputTokens + args.outputTokens,
    costUsd,
    idempotencyKey: `costlog:${costLogRow.id}`,
  });
  await emit({
    tenantId: ctx.tenantId,
    workspaceId: ctx.workspaceId,
    runId: ctx.runId,
    type: RunEventType.LLM_CALL,
    payload: {
      provider: "anthropic",
      model: args.model,
      inputTokens: args.inputTokens,
      outputTokens: args.outputTokens,
      costUsd,
      durationMs: args.durationMs,
    },
  });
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

  /**
   * Anthropic-compatible /v1/messages — the standard endpoint opencode (and any
   * off-the-shelf Anthropic client) calls. Same choke point: run-token auth,
   * spend cap, metering, LLM_CALL events. Transparently proxies to Anthropic
   * (streaming or not), so tools/tool_use flow through untouched, and meters
   * from the reported usage. Provider API keys never leave this process.
   */
  app.post(
    "/v1/messages",
    (req: GatewayRequest, res: Response, next) => {
      const header = req.headers.authorization;
      const token =
        (header?.startsWith("Bearer ") ? header.slice(7) : undefined) ??
        (typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : undefined);
      const ctx = token ? resolveRunToken(token) : null;
      if (!ctx) {
        res.status(401).json({ type: "error", error: { type: "authentication_error", message: "Invalid or expired run token." } });
        return;
      }
      req.runCtx = ctx;
      next();
    },
    async (req: GatewayRequest, res: Response) => {
      const ctx = req.runCtx as RunTokenContext;
      checkRateLimit(ctx.runId);
      await assertSpendCapNotExceeded(ctx.tenantId);

      const body = (req.body ?? {}) as Record<string, unknown>;
      const model = typeof body.model === "string" ? body.model.replace(/^anthropic\//, "") : "";
      if (!model) {
        res.status(400).json({ type: "error", error: { type: "invalid_request_error", message: "model is required." } });
        return;
      }
      if (!config.ANTHROPIC_API_KEY) {
        res.status(502).json({ type: "error", error: { type: "api_error", message: "ANTHROPIC_API_KEY is not configured." } });
        return;
      }

      const pricing = config.LLM_OVERRIDE === "ollama" ? null : await resolvePricing(model);
      if (pricing && !pricing.known && config.BILLING_ENFORCE_QUOTAS) {
        res.status(422).json({ type: "error", error: { type: "invalid_request_error", message: `Unknown model "${model}".` } });
        return;
      }

      const startedAt = Date.now();
      const upstream = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": config.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...body, model }),
      });

      const finish = async (inputTokens: number, outputTokens: number) => {
        await meterLlmCall(ctx, { model, inputTokens, outputTokens, durationMs: Date.now() - startedAt, pricing });
      };

      const wantsStream = body.stream === true;
      if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => "");
        res.status(upstream.status || 502).type(upstream.headers.get("content-type") ?? "application/json").send(text);
        return;
      }

      if (!wantsStream) {
        const data = (await upstream.json()) as { usage?: { input_tokens?: number; output_tokens?: number } };
        await finish(data.usage?.input_tokens ?? 0, data.usage?.output_tokens ?? 0);
        res.json(data);
        return;
      }

      // Streaming: pipe SSE straight through, sniffing usage for metering.
      res.status(upstream.status);
      res.setHeader("content-type", upstream.headers.get("content-type") ?? "text/event-stream");
      res.setHeader("cache-control", "no-cache");
      let inputTokens = 0;
      let outputTokens = 0;
      let buf = "";
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          res.write(chunk);
          buf += chunk;
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith("data:")) continue;
            try {
              const evt = JSON.parse(line.slice(5).trim());
              if (evt?.message?.usage?.input_tokens) inputTokens = evt.message.usage.input_tokens;
              if (evt?.usage?.output_tokens) outputTokens = evt.usage.output_tokens;
              if (evt?.usage?.input_tokens) inputTokens = evt.usage.input_tokens;
            } catch {
              /* non-JSON keepalive line */
            }
          }
        }
      } finally {
        res.end();
        await finish(inputTokens, outputTokens).catch((err) => logger.warn({ err }, "stream meter failed"));
      }
    }
  );

  // MCP tool proxy + delegation — same internal listener, same trust model.
  mountMcpProxy(app);
  // Trigger.dev → backend orchestration entrypoint.
  mountOrchestratorDispatch(app);

  app.use(errorHandler);
  return app;
}
