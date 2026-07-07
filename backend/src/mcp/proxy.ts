import { Express, Request, Response } from "express";
import { MCPServerType, RunEventType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { HttpError, validateBody } from "../middleware/error";
import { resolveRunToken, RunTokenContext } from "../llm/tokens";
import { emit } from "../events/event.service";
import { allowedToolsOf, discoveredToolsOf, getAccessToken, isMcpServer, mcpBaseUrlOf, mcpTokenOf } from "./mcp.service";
import { executeRemoteTool } from "./tools";
import { flattenToolResult, McpClient } from "./client";
import { executeDelegation } from "../queue/delegation";
import { refreshActivepiecesToken } from "../integrations/activepieces/refresh";

const CallSchema = z.object({
  server: z.string().min(1),
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
});

interface ProxyRequest extends Request {
  runCtx?: RunTokenContext;
}

function summarizeArgs(args: Record<string, unknown>): string {
  const summary: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (/token|secret|authorization|password|apikey/i.test(key)) {
      summary[key] = "[REDACTED]";
    } else if (typeof value === "string" && value.length > 120) {
      summary[key] = value.slice(0, 120) + "…";
    } else {
      summary[key] = value;
    }
  }
  return JSON.stringify(summary).slice(0, 1000);
}

/**
 * MCP Proxy (§5.1) — mounted on the internal gateway listener. Containers
 * request tool calls with their run token; OAuth tokens never leave the host.
 * The special server "platform" exposes the delegate_to_agent tool [P1].
 */
export function mountMcpProxy(app: Express): void {
  app.post(
    "/internal/tools/v1/call",
    (req: ProxyRequest, res: Response, next) => {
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
    validateBody(CallSchema),
    async (req: ProxyRequest, res: Response) => {
      const ctx = req.runCtx as RunTokenContext;
      const body = req.body as z.infer<typeof CallSchema>;
      const startedAt = Date.now();

      /* Delegation tool [P1] — handled by the run pipeline. */
      if (body.server === "platform") {
        if (body.tool !== "delegate_to_agent") {
          throw new HttpError(422, "VALIDATION_ERROR", 'Platform server only exposes "delegate_to_agent".');
        }
        const agentType = String(body.args.agentType ?? "");
        const task = String(body.args.task ?? "");
        if (!agentType || !task) {
          throw new HttpError(422, "VALIDATION_ERROR", "delegate_to_agent requires agentType and task.");
        }
        const result = await executeDelegation(ctx, { agentType, task });
        await emit({
          tenantId: ctx.tenantId,
          workspaceId: ctx.workspaceId,
          runId: ctx.runId,
          type: RunEventType.TOOL_CALL,
          payload: {
            server: "platform",
            tool: "delegate_to_agent",
            argsSummary: summarizeArgs(body.args),
            success: result.status === "SUCCEEDED",
            durationMs: Date.now() - startedAt,
            resultBytes: (result.output ?? result.error ?? "").length,
          },
        });
        res.json({ result });
        return;
      }

      /* Remote MCP tools — server must belong to the run's workspace. Match the
         name case-insensitively so a model that lowercases "Github" still hits it. */
      const server = await prisma.mCPServer.findFirst({
        where: {
          tenantId: ctx.tenantId,
          workspaceId: ctx.workspaceId,
          name: { equals: body.server, mode: "insensitive" },
        },
        include: { connection: true },
      });
      if (!server) {
        throw new HttpError(404, "NOT_FOUND", `No MCP server named "${body.server}" in this workspace.`);
      }
      if (!server.enabled) {
        throw new HttpError(409, "DISABLED", `MCP server "${server.name}" is disabled.`);
      }
      if (server.type === MCPServerType.FILESYSTEM) {
        throw new HttpError(422, "VALIDATION_ERROR", "Filesystem tools run inside the container.");
      }
      if (!allowedToolsOf(server).includes(body.tool)) {
        throw new HttpError(403, "TOOL_NOT_ALLOWED", `Tool "${body.tool}" is not in allowedTools.`);
      }

      /* MCP-transport HTTP servers: route the call through the generic MCP
         client (JSON-RPC over Streamable HTTP). The discovered tool is already
         known to be in allowedTools; the bearer token stays host-side. */
      if (isMcpServer(server)) {
        const url = mcpBaseUrlOf(server);
        if (!url) throw new HttpError(422, "VALIDATION_ERROR", "MCP server has no baseUrl.");
        let success = false;
        let resultBytes = 0;
        try {
          let raw: unknown;
          try {
            const client = new McpClient({ url, token: mcpTokenOf(server) });
            raw = await client.toolsCall(body.tool, body.args);
          } catch (err) {
            // Activepieces MCP tokens expire — on a 401, self-heal by re-minting
            // once and retrying, so agent tool calls don't break over time.
            if (
              err instanceof HttpError &&
              err.code === "MCP_UNAUTHORIZED" &&
              server.name === "activepieces"
            ) {
              const fresh = await refreshActivepiecesToken(server);
              if (!fresh) throw err;
              raw = await new McpClient({ url, token: fresh }).toolsCall(body.tool, body.args);
            } else {
              throw err;
            }
          }
          const result = flattenToolResult(raw);
          success = true;
          const json = JSON.stringify(result ?? null);
          resultBytes = json.length;
          res.json({ result });
        } finally {
          await emit({
            tenantId: ctx.tenantId,
            workspaceId: ctx.workspaceId,
            runId: ctx.runId,
            type: RunEventType.TOOL_CALL,
            payload: {
              server: server.name,
              tool: body.tool,
              argsSummary: summarizeArgs(body.args),
              success,
              durationMs: Date.now() - startedAt,
              resultBytes,
            },
          }).catch((err) => logger.warn({ err }, "tool call event emit failed"));
        }
        return;
      }

      const OAUTH_TYPES = new Set<MCPServerType>([
        MCPServerType.GITHUB,
        MCPServerType.SLACK,
        MCPServerType.GOOGLE,
      ]);
      const accessToken = OAUTH_TYPES.has(server.type) ? await getAccessToken(server) : null;

      let success = false;
      let resultBytes = 0;
      try {
        const { result, resultBytes: bytes } = await executeRemoteTool(
          server,
          accessToken,
          body.tool,
          body.args
        );
        success = true;
        resultBytes = bytes;
        res.json({ result });
      } finally {
        await emit({
          tenantId: ctx.tenantId,
          workspaceId: ctx.workspaceId,
          runId: ctx.runId,
          type: RunEventType.TOOL_CALL,
          payload: {
            server: server.name,
            tool: body.tool,
            argsSummary: summarizeArgs(body.args),
            success,
            durationMs: Date.now() - startedAt,
            resultBytes,
          },
        }).catch((err) => logger.warn({ err }, "tool call event emit failed"));
      }
    }
  );

  /* Tool catalog for the in-container opencode bridge: the workspace's callable
     remote tools (name + schema + owning server), so opencode can advertise them
     and route each call back through /call. Filesystem is opencode-native. */
  app.get(
    "/internal/tools/v1/list",
    (req: ProxyRequest, res: Response, next) => {
      const header = req.headers.authorization;
      const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
      const ctx = token ? resolveRunToken(token) : null;
      if (!ctx) {
        res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Invalid or expired run token." } });
        return;
      }
      req.runCtx = ctx;
      next();
    },
    async (req: ProxyRequest, res: Response) => {
      const ctx = req.runCtx as RunTokenContext;
      const servers = await prisma.mCPServer.findMany({
        where: { tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, enabled: true },
      });
      const tools: Array<{ name: string; description: string; inputSchema: unknown; server: string }> = [];
      for (const s of servers) {
        if (s.type === MCPServerType.FILESYSTEM) continue;
        if (isMcpServer(s)) {
          for (const t of discoveredToolsOf(s)) {
            tools.push({
              name: t.name,
              description: t.description ?? "",
              inputSchema: (t as { inputSchema?: unknown }).inputSchema ?? { type: "object" },
              server: s.name,
            });
          }
        } else {
          for (const name of allowedToolsOf(s)) {
            tools.push({ name, description: "", inputSchema: { type: "object" }, server: s.name });
          }
        }
      }
      tools.push({
        name: "delegate_to_agent",
        description: "Hand a sub-task to another agent (planner, developer, qa, reviewer, marketing).",
        inputSchema: {
          type: "object",
          properties: { agentType: { type: "string" }, task: { type: "string" } },
          required: ["agentType", "task"],
        },
        server: "platform",
      });
      res.json({ tools });
    }
  );
}
