import { Router, Response, Request } from "express";
import { MCPServerType, Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { validateBody } from "../middleware/error";
import {
  connectServerWithToken,
  createServer,
  deleteServer,
  discoverServerTools,
  handleOAuthCallback,
  listServers,
  renameServer,
  setServerEnabled,
  startConnect,
} from "./mcp.service";

const ConnectTokenSchema = z.object({ token: z.string().trim().min(1).max(500) });

/* ---------- /api/workspaces/:id/mcp-servers ---------- */

export const workspaceMcpRouter = Router();
workspaceMcpRouter.use(requireAuth);

const CreateServerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(50)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "Use lowercase letters, numbers, - and _ only."),
  type: z.enum(MCPServerType),
  config: z.record(z.string(), z.unknown()).default({}),
  allowedTools: z.array(z.string().min(1)).max(50).default([]),
});

workspaceMcpRouter.post(
  "/:id/mcp-servers",
  requireRole(Role.ADMIN),
  validateBody(CreateServerSchema),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof CreateServerSchema>;
    const server = await createServer(req.auth!.tenantId, String(req.params.id), {
      name: body.name,
      type: body.type,
      config: { ...body.config, allowedTools: body.allowedTools },
    });
    res.status(201).json({ server });
  }
);

workspaceMcpRouter.get("/:id/mcp-servers", async (req: AuthedRequest, res: Response) => {
  res.json({ servers: await listServers(req.auth!.tenantId, String(req.params.id)) });
});

/* ---------- /api/mcp-servers/:id ---------- */

export const mcpServersRouter = Router();
mcpServersRouter.use(requireAuth);

const RenameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(50)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "Use lowercase letters, numbers, - and _ only."),
});

mcpServersRouter.patch(
  "/:id",
  requireRole(Role.ADMIN),
  validateBody(RenameSchema),
  async (req: AuthedRequest, res: Response) => {
    const server = await renameServer(req.auth!.tenantId, String(req.params.id), req.body.name);
    res.json({ server });
  }
);

mcpServersRouter.post("/:id/connect", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  res.json(await startConnect(req.auth!.tenantId, String(req.params.id)));
});

// Connect with a Personal Access Token / bearer token (no browser OAuth).
mcpServersRouter.post(
  "/:id/connect-token",
  requireRole(Role.ADMIN),
  validateBody(ConnectTokenSchema),
  async (req: AuthedRequest, res: Response) => {
    res.json({ server: await connectServerWithToken(req.auth!.tenantId, String(req.params.id), req.body.token) });
  }
);

// Discover tools from an MCP-transport HTTP server (config.mcp === true).
mcpServersRouter.post("/:id/discover", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  const { server, tools } = await discoverServerTools(req.auth!.tenantId, String(req.params.id));
  res.json({ server, tools });
});

mcpServersRouter.post("/:id/enable", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  res.json({ server: await setServerEnabled(req.auth!.tenantId, String(req.params.id), true) });
});

mcpServersRouter.post("/:id/disable", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  res.json({ server: await setServerEnabled(req.auth!.tenantId, String(req.params.id), false) });
});

mcpServersRouter.delete("/:id", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  await deleteServer(req.auth!.tenantId, String(req.params.id));
  res.json({ message: "MCP server deleted." });
});

/* ---------- /api/mcp/oauth/callback (public, state-validated) ---------- */

export const mcpOAuthRouter = Router();

// Simple per-IP rate limit for the public callback [P2].
const callbackHits = new Map<string, { windowStart: number; count: number }>();

function callbackRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = callbackHits.get(ip);
  if (!entry || now - entry.windowStart > 60_000) {
    callbackHits.set(ip, { windowStart: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > 10;
}

mcpOAuthRouter.get(["/callback", "/:provider/callback", "/oauth/callback"] as never, async (req: Request, res: Response) => {
  if (callbackRateLimited(req.ip ?? "unknown")) {
    res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests." } });
    return;
  }
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const state = typeof req.query.state === "string" ? req.query.state : "";
  if (!code || !state) {
    res.status(400).json({
      error: { code: "VALIDATION_ERROR", message: "Missing code or state." },
    });
    return;
  }
  const redirectTo = await handleOAuthCallback(code, state);
  res.redirect(302, redirectTo);
});
