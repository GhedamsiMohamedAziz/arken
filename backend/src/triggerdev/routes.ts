import { Router, Request, Response } from "express";
import { randomBytes } from "crypto";
import { HookProvider, Prisma, Role, TriggerType } from "@prisma/client";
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
import {
  slackUrlChallenge,
  summarizeWebhookEvent,
  verifyWebhookSignature,
} from "./webhook-verify";
import { runFlowNow } from "../marketplace/service";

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
    // Optional signing secret — when set, incoming deliveries must carry a valid
    // provider signature (GitHub HMAC, Slack v0, or generic X-Hook-Signature).
    secret: z.string().min(8).max(256).optional(),
  })
  .refine((v) => Boolean(v.agentId) !== Boolean(v.workflowId), {
    message: "Provide exactly one target: agentId OR workflowId.",
  });

/** Never expose the signing secret in responses — surface only whether one is set. */
function toPublicHook<T extends { secret: string | null }>(
  hook: T,
): Omit<T, "secret"> & { hasSecret: boolean } {
  const { secret, ...rest } = hook;
  return { ...rest, hasSecret: secret !== null && secret !== "" };
}

/** The signature scheme follows the trigger source; everything else is generic. */
function providerForSource(source: TriggerType): HookProvider {
  switch (source) {
    case TriggerType.GITHUB:
      return HookProvider.GITHUB;
    case TriggerType.SLACK:
      return HookProvider.SLACK;
    case TriggerType.GMAIL:
      return HookProvider.GMAIL;
    default:
      return HookProvider.GENERIC;
  }
}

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
          provider: providerForSource(req.body.source),
          secret: req.body.secret ?? null,
          inputTemplate: req.body.inputTemplate,
          token: `wht_${randomBytes(24).toString("base64url")}`,
        },
      });
      res.status(201).json({ hook: toPublicHook(hook) });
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
  res.json({ hooks: hooks.map(toPublicHook) });
});

const CreateScheduleSchema = z
  .object({
    name: z.string().trim().min(2).max(50),
    agentId: z.string().min(1).optional(),
    workflowId: z.string().min(1).optional(),
    cron: z.string().trim().min(9).max(50),
    timezone: z.string().trim().min(1).max(64).default("UTC"),
    input: z.string().trim().min(1).max(20_000),
  })
  .refine((v) => Boolean(v.agentId) !== Boolean(v.workflowId), {
    message: "Provide exactly one target: agentId OR workflowId.",
  });

/** True when `tz` is an IANA zone the runtime recognizes (e.g. "America/New_York"). */
function isValidTimeZone(tz: string): boolean {
  try {
    // Throws RangeError for unknown zones.
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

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
    const timezone = req.body.timezone ?? "UTC";
    if (!isValidTimeZone(timezone)) {
      throw new HttpError(422, "VALIDATION_ERROR", "Unknown timezone (expected an IANA zone).");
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
          timezone,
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

// Update schemas widen the legacy enabled-only PATCH: every field is optional,
// so `{ enabled }` bodies keep working while the edit UI can send more.
const UpdateHookSchema = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(2).max(50).optional(),
    source: z.enum(TriggerType).optional(),
    agentId: z.string().min(1).optional(),
    workflowId: z.string().min(1).optional(),
    inputTemplate: z.string().trim().min(1).max(20_000).optional(),
    // string sets/rotates the signing secret; null clears it (disables verification).
    secret: z.string().min(8).max(256).nullable().optional(),
  })
  .refine((v) => !(v.agentId && v.workflowId), {
    message: "Provide exactly one target: agentId OR workflowId.",
  });

const UpdateScheduleSchema = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(2).max(50).optional(),
    cron: z.string().trim().min(9).max(50).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    agentId: z.string().min(1).optional(),
    workflowId: z.string().min(1).optional(),
    input: z.string().trim().min(1).max(20_000).optional(),
  })
  .refine((v) => !(v.agentId && v.workflowId), {
    message: "Provide exactly one target: agentId OR workflowId.",
  });

triggerResourcesRouter.patch(
  "/hooks/:id",
  requireRole(Role.ADMIN),
  validateBody(UpdateHookSchema),
  async (req: AuthedRequest, res: Response) => {
    const hook = await prisma.triggerHook.findFirst({
      where: { id: String(req.params.id), tenantId: req.auth!.tenantId },
    });
    if (!hook) throw notFound();

    const data: Prisma.TriggerHookUpdateInput = {};
    if (req.body.enabled !== undefined) data.enabled = req.body.enabled;
    if (req.body.name !== undefined) data.name = req.body.name;
    if (req.body.source !== undefined) {
      // Provider (signature scheme) follows the source, so keep them in lockstep.
      data.source = req.body.source;
      data.provider = providerForSource(req.body.source);
    }
    if (req.body.secret !== undefined) data.secret = req.body.secret; // null clears it
    if (req.body.inputTemplate !== undefined) data.inputTemplate = req.body.inputTemplate;
    // Switching the target nulls out the other side so exactly one stays set.
    if (req.body.agentId !== undefined) {
      await assertTarget(hook.tenantId, hook.workspaceId, req.body.agentId, undefined);
      data.agentId = req.body.agentId;
      data.workflowId = null;
    } else if (req.body.workflowId !== undefined) {
      await assertTarget(hook.tenantId, hook.workspaceId, undefined, req.body.workflowId);
      data.workflowId = req.body.workflowId;
      data.agentId = null;
    }

    try {
      const updated = await prisma.triggerHook.update({ where: { id: hook.id }, data });
      res.json({ hook: toPublicHook(updated) });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new HttpError(409, "NAME_TAKEN", "A hook with this name already exists.");
      }
      throw err;
    }
  }
);

triggerResourcesRouter.patch(
  "/schedules/:id",
  requireRole(Role.ADMIN),
  validateBody(UpdateScheduleSchema),
  async (req: AuthedRequest, res: Response) => {
    const schedule = await prisma.triggerSchedule.findFirst({
      where: { id: String(req.params.id), tenantId: req.auth!.tenantId },
    });
    if (!schedule) throw notFound();

    if (req.body.cron !== undefined && !isValidCron(req.body.cron)) {
      throw new HttpError(422, "VALIDATION_ERROR", "Invalid cron expression (5 fields).");
    }
    if (req.body.timezone !== undefined && !isValidTimeZone(req.body.timezone)) {
      throw new HttpError(422, "VALIDATION_ERROR", "Unknown timezone (expected an IANA zone).");
    }

    const data: Prisma.TriggerScheduleUpdateInput = {};
    if (req.body.enabled !== undefined) data.enabled = req.body.enabled;
    if (req.body.name !== undefined) data.name = req.body.name;
    if (req.body.cron !== undefined) data.cron = req.body.cron;
    if (req.body.timezone !== undefined) data.timezone = req.body.timezone;
    if (req.body.input !== undefined) data.input = req.body.input;
    if (req.body.agentId !== undefined) {
      await assertTarget(schedule.tenantId, schedule.workspaceId, req.body.agentId, undefined);
      data.agentId = req.body.agentId;
      data.workflowId = null;
    } else if (req.body.workflowId !== undefined) {
      await assertTarget(schedule.tenantId, schedule.workspaceId, undefined, req.body.workflowId);
      data.workflowId = req.body.workflowId;
      data.agentId = null;
    }

    try {
      const updated = await prisma.triggerSchedule.update({ where: { id: schedule.id }, data });
      await syncScheduleWithTriggerDev(schedule.id);
      res.json({ schedule: updated });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new HttpError(409, "NAME_TAKEN", "A schedule with this name already exists.");
      }
      throw err;
    }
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

  // Slack registers its Events API URL with a one-off challenge — echo it back
  // (no signature required, nothing to enqueue).
  const challenge = slackUrlChallenge(hook.provider, req.body);
  if (challenge) {
    res.json({ challenge });
    return;
  }

  // Authenticity: when the hook has a secret, require a valid provider signature
  // over the exact bytes received.
  const rawBody =
    (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  const verdict = verifyWebhookSignature(hook.provider, hook.secret, rawBody, req.headers);
  if (!verdict.ok) {
    res.status(401).json({
      error: { code: "INVALID_SIGNATURE", message: "Webhook signature verification failed." },
    });
    return;
  }

  // Distill the (often huge) provider payload into a compact, agent-facing summary.
  const { eventLabel, summary } = summarizeWebhookEvent(hook.provider, req.headers, req.body);
  const baseSource = `${hook.source.toLowerCase()}:${hook.name}`;

  // A hook installed from the marketplace runs a native Flow via the engine.
  if (hook.flowId) {
    const flowRun = await runFlowNow(hook.tenantId, hook.flowId, summary);
    res.status(202).json({ flowRunId: flowRun.id, status: flowRun.status });
    return;
  }

  const triggerRun = await enqueueTrigger({
    tenantId: hook.tenantId,
    workspaceId: hook.workspaceId,
    agentId: hook.agentId ?? undefined,
    triggerType: hook.source,
    source: eventLabel ? `${baseSource}:${eventLabel}` : baseSource,
    payload: summary,
    hookId: hook.id,
  });

  res.status(202).json({ triggerRunId: triggerRun.id, status: triggerRun.status });
});
