import { Router, Request, Response } from "express";
import { randomBytes } from "crypto";
import { Prisma, Role, TriggerType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../prisma";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { HttpError, notFound, validateBody } from "../middleware/error";
import { getWorkspace } from "../services/workspace.service";
import { getAgent } from "../services/agent.service";
import { getWorkflow } from "../workflows/workflow.service";
import { isValidCron } from "./cron";
import { enqueueTrigger } from "./client";
import { syncScheduleWithTriggerDev } from "./scheduler";

/* ---------- Tenant-scoped management: /api/workspaces/:id/... ---------- */

export const workspaceTriggersRouter = Router();
workspaceTriggersRouter.use(requireAuth);

const CreateHookSchema = z
  .object({
    name: z.string().trim().min(2).max(50),
    agentId: z.string().min(1).optional(),
    workflowId: z.string().min(1).optional(),
    source: z.enum(TriggerType),
    inputTemplate: z.string().trim().min(1).max(20_000).default("{{payload}}"),
  })
  .refine((v) => Boolean(v.agentId) !== Boolean(v.workflowId), {
    message: "Provide exactly one target: agentId OR workflowId.",
  });

workspaceTriggersRouter.post(
  "/:id/hooks",
  requireRole(Role.ADMIN),
  validateBody(CreateHookSchema),
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspace = await getWorkspace(tenantId, String(req.params.id));
    await assertTarget(tenantId, workspace.id, req.body.agentId, req.body.workflowId);
    try {
      const hook = await prisma.triggerHook.create({
        data: {
          tenantId,
          workspaceId: workspace.id,
          agentId: req.body.agentId ?? null,
          workflowId: req.body.workflowId ?? null,
          name: req.body.name,
          source: req.body.source,
          inputTemplate: req.body.inputTemplate,
          token: `wht_${randomBytes(24).toString("base64url")}`,
        },
      });
      res.status(201).json({ hook });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new HttpError(409, "NAME_TAKEN", "A hook with this name already exists.");
      }
      throw err;
    }
  }
);

workspaceTriggersRouter.get("/:id/hooks", async (req: AuthedRequest, res: Response) => {
  await getWorkspace(req.auth!.tenantId, String(req.params.id));
  const hooks = await prisma.triggerHook.findMany({
    where: { tenantId: req.auth!.tenantId, workspaceId: String(req.params.id) },
    orderBy: { createdAt: "asc" },
  });
  res.json({ hooks });
});

const CreateScheduleSchema = z
  .object({
    name: z.string().trim().min(2).max(50),
    agentId: z.string().min(1).optional(),
    workflowId: z.string().min(1).optional(),
    cron: z.string().trim().min(9).max(50),
    input: z.string().trim().min(1).max(20_000),
  })
  .refine((v) => Boolean(v.agentId) !== Boolean(v.workflowId), {
    message: "Provide exactly one target: agentId OR workflowId.",
  });

/** The target (agent or workflow) must exist and belong to this workspace. */
async function assertTarget(
  tenantId: string,
  workspaceId: string,
  agentId?: string,
  workflowId?: string
): Promise<void> {
  if (agentId) {
    const agent = await getAgent(tenantId, agentId);
    if (agent.workspaceId !== workspaceId) {
      throw new HttpError(422, "VALIDATION_ERROR", "Agent does not belong to this workspace.");
    }
  }
  if (workflowId) {
    const workflow = await getWorkflow(tenantId, workflowId);
    if (workflow.workspaceId !== workspaceId) {
      throw new HttpError(422, "VALIDATION_ERROR", "Workflow does not belong to this workspace.");
    }
  }
}

workspaceTriggersRouter.post(
  "/:id/schedules",
  requireRole(Role.ADMIN),
  validateBody(CreateScheduleSchema),
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspace = await getWorkspace(tenantId, String(req.params.id));
    await assertTarget(tenantId, workspace.id, req.body.agentId, req.body.workflowId);
    if (!isValidCron(req.body.cron)) {
      throw new HttpError(422, "VALIDATION_ERROR", "Invalid cron expression (5 fields).");
    }
    try {
      const schedule = await prisma.triggerSchedule.create({
        data: {
          tenantId,
          workspaceId: workspace.id,
          agentId: req.body.agentId ?? null,
          workflowId: req.body.workflowId ?? null,
          name: req.body.name,
          cron: req.body.cron,
          input: req.body.input,
        },
      });
      await syncScheduleWithTriggerDev(schedule.id);
      res.status(201).json({ schedule });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new HttpError(409, "NAME_TAKEN", "A schedule with this name already exists.");
      }
      throw err;
    }
  }
);

workspaceTriggersRouter.get("/:id/schedules", async (req: AuthedRequest, res: Response) => {
  await getWorkspace(req.auth!.tenantId, String(req.params.id));
  const schedules = await prisma.triggerSchedule.findMany({
    where: { tenantId: req.auth!.tenantId, workspaceId: String(req.params.id) },
    orderBy: { createdAt: "asc" },
  });
  res.json({ schedules });
});

/** Tenant-scoped trigger activity for the Automations page. */
workspaceTriggersRouter.get(
  "/:id/trigger-runs",
  async (req: AuthedRequest, res: Response) => {
    await getWorkspace(req.auth!.tenantId, String(req.params.id));
    const limit = Math.min(Number(req.query.limit) || 15, 50);
    const rows = await prisma.triggerRun.findMany({
      where: { tenantId: req.auth!.tenantId, workspaceId: String(req.params.id) },
      include: {
        runs: { select: { id: true, costUsd: true } },
        executions: { select: { id: true, totalCostUsd: true, status: true } },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    res.json({
      triggerRuns: rows.map((r) => ({
        id: r.id,
        triggerType: r.triggerType,
        source: r.source,
        status: r.status,
        retryCount: r.retryCount,
        hookId: r.hookId,
        scheduleId: r.scheduleId,
        errorMessage: r.errorMessage,
        extRunId: r.extRunId,
        runIds: r.runs.map((run) => run.id),
        executionIds: r.executions.map((e) => e.id),
        costUsd:
          r.runs.reduce((acc, run) => acc + Number(run.costUsd), 0) +
          r.executions.reduce((acc, e) => acc + Number(e.totalCostUsd), 0),
        startedAt: r.startedAt?.toISOString() ?? null,
        finishedAt: r.finishedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
    });
  }
);

/* ---------- Tenant-scoped deletion: /api/trigger-hooks/:id etc. ---------- */

export const triggerResourcesRouter = Router();
triggerResourcesRouter.use(requireAuth);

triggerResourcesRouter.delete("/hooks/:id", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  const hook = await prisma.triggerHook.findFirst({
    where: { id: String(req.params.id), tenantId: req.auth!.tenantId },
  });
  if (!hook) throw notFound();
  await prisma.triggerHook.delete({ where: { id: hook.id } });
  res.json({ message: "Hook deleted." });
});

const EnabledSchema = z.object({ enabled: z.boolean() });

triggerResourcesRouter.patch(
  "/hooks/:id",
  requireRole(Role.ADMIN),
  validateBody(EnabledSchema),
  async (req: AuthedRequest, res: Response) => {
    const hook = await prisma.triggerHook.findFirst({
      where: { id: String(req.params.id), tenantId: req.auth!.tenantId },
    });
    if (!hook) throw notFound();
    const updated = await prisma.triggerHook.update({
      where: { id: hook.id },
      data: { enabled: req.body.enabled },
    });
    res.json({ hook: updated });
  }
);

triggerResourcesRouter.patch(
  "/schedules/:id",
  requireRole(Role.ADMIN),
  validateBody(EnabledSchema),
  async (req: AuthedRequest, res: Response) => {
    const schedule = await prisma.triggerSchedule.findFirst({
      where: { id: String(req.params.id), tenantId: req.auth!.tenantId },
    });
    if (!schedule) throw notFound();
    const updated = await prisma.triggerSchedule.update({
      where: { id: schedule.id },
      data: { enabled: req.body.enabled },
    });
    await syncScheduleWithTriggerDev(schedule.id);
    res.json({ schedule: updated });
  }
);

triggerResourcesRouter.delete("/schedules/:id", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  const schedule = await prisma.triggerSchedule.findFirst({
    where: { id: String(req.params.id), tenantId: req.auth!.tenantId },
  });
  if (!schedule) throw notFound();
  await prisma.triggerSchedule.update({ where: { id: schedule.id }, data: { enabled: false } });
  await syncScheduleWithTriggerDev(schedule.id);
  await prisma.triggerSchedule.delete({ where: { id: schedule.id } });
  res.json({ message: "Schedule deleted." });
});

/* ---------- Public webhook ingress: POST /api/hooks/:token ---------- */

export const hookIngressRouter = Router();

// Basic per-IP rate limit for the public ingress.
const ingressHits = new Map<string, { windowStart: number; count: number }>();

function ingressRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = ingressHits.get(ip);
  if (!entry || now - entry.windowStart > 60_000) {
    ingressHits.set(ip, { windowStart: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > 60;
}

hookIngressRouter.post("/:token", async (req: Request, res: Response) => {
  if (ingressRateLimited(req.ip ?? "unknown")) {
    res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests." } });
    return;
  }
  const hook = await prisma.triggerHook.findUnique({
    where: { token: String(req.params.token) },
  });
  if (!hook || !hook.enabled) throw notFound();

  const triggerRun = await enqueueTrigger({
    tenantId: hook.tenantId,
    workspaceId: hook.workspaceId,
    agentId: hook.agentId ?? undefined,
    triggerType: hook.source,
    source: `${hook.source.toLowerCase()}:${hook.name}`,
    payload: req.body,
    hookId: hook.id,
  });

  res.status(202).json({ triggerRunId: triggerRun.id, status: triggerRun.status });
});
