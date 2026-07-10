import { Router, Response } from "express";
import { AgentType, Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { validateBody } from "../middleware/error";
import {
  createWorkspace,
  deleteWorkspace,
  getWorkspaceDetail,
  listWorkspaces,
  startWorkspace,
  stopWorkspace,
} from "../services/workspace.service";
import { createAgent, listAgents } from "../services/agent.service";
import { createRun } from "../services/run.service";
import { recordAudit } from "../services/audit.service";

export const workspacesRouter = Router();

workspacesRouter.use(requireAuth);

const CreateWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters.")
    .max(50)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9 _-]*$/, "Use letters, numbers, spaces, - and _ only."),
});

workspacesRouter.post(
  "/",
  requireRole(Role.ADMIN),
  validateBody(CreateWorkspaceSchema),
  async (req: AuthedRequest, res: Response) => {
    const ws = await createWorkspace(req.auth!.tenantId, req.auth!.userId, req.body.name);
    await recordAudit({
      tenantId: req.auth!.tenantId,
      actorUserId: req.auth!.userId,
      action: "workspace.created",
      targetType: "workspace",
      targetId: ws.id,
      targetLabel: ws.name,
    });
    res.status(201).json({ workspace: ws });
  }
);

workspacesRouter.get("/", async (req: AuthedRequest, res: Response) => {
  res.json({ workspaces: await listWorkspaces(req.auth!.tenantId) });
});

workspacesRouter.get("/:id", async (req: AuthedRequest, res: Response) => {
  res.json({ workspace: await getWorkspaceDetail(req.auth!.tenantId, String(req.params.id)) });
});

workspacesRouter.post("/:id/start", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  res.json({ workspace: await startWorkspace(req.auth!.tenantId, String(req.params.id)) });
});

workspacesRouter.post("/:id/stop", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  res.json({ workspace: await stopWorkspace(req.auth!.tenantId, String(req.params.id)) });
});

workspacesRouter.delete("/:id", requireRole(Role.OWNER), async (req: AuthedRequest, res: Response) => {
  const purge = req.query.purge === "true";
  await deleteWorkspace(req.auth!.tenantId, String(req.params.id), purge);
  await recordAudit({
    tenantId: req.auth!.tenantId,
    actorUserId: req.auth!.userId,
    action: "workspace.deleted",
    targetType: "workspace",
    targetId: String(req.params.id),
    metadata: { purge },
  });
  res.json({ message: "Workspace deleted." });
});

/* ---------- Agents ---------- */

workspacesRouter.get("/:id/agents", async (req: AuthedRequest, res: Response) => {
  res.json({ agents: await listAgents(req.auth!.tenantId, String(req.params.id)) });
});

const CreateAgentSchema = z.object({
  name: z.string().trim().min(2).max(50),
  model: z.string().trim().min(1).max(100),
  systemPrompt: z.string().trim().min(10).max(20_000),
  type: z.enum(AgentType).optional(),
});

workspacesRouter.post(
  "/:id/agents",
  requireRole(Role.ADMIN),
  validateBody(CreateAgentSchema),
  async (req: AuthedRequest, res: Response) => {
    const agent = await createAgent(req.auth!.tenantId, String(req.params.id), req.body);
    res.status(201).json({ agent });
  }
);

/* ---------- Run creation ---------- */

const CreateRunSchema = z.object({
  agentId: z.string().min(1),
  input: z.string().trim().min(1).max(100_000),
  timeoutMs: z.number().int().positive().optional(),
  // Task-scoped agent-loop budget (only tightens the plan cap).
  maxRounds: z.number().int().min(1).max(100).optional(),
  rerunOfRunId: z.string().min(1).optional(),
});

workspacesRouter.post(
  "/:id/runs",
  validateBody(CreateRunSchema),
  async (req: AuthedRequest, res: Response) => {
    const idempotencyKey = req.headers["idempotency-key"];
    const { run, replayed } = await createRun(req.auth!.tenantId, {
      workspaceId: String(req.params.id),
      agentId: req.body.agentId,
      input: req.body.input,
      timeoutMs: req.body.timeoutMs,
      maxRounds: req.body.maxRounds,
      rerunOfRunId: req.body.rerunOfRunId,
      idempotencyKey: typeof idempotencyKey === "string" ? idempotencyKey : undefined,
    });
    res.status(replayed ? 200 : 202).json({ runId: run.id, status: run.status });
  }
);
