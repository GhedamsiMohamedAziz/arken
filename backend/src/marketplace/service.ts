import { randomBytes } from "crypto";
import { FlowRunStatus, HookProvider, Prisma, TriggerType } from "@prisma/client";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { HttpError, notFound } from "../middleware/error";
import { createRun } from "../services/run.service";
import { notifyWorkspaceOwner } from "../services/notification.service";
import { resolveWorkspaceConnectionToken, runWorkspaceAppAction } from "../mcp/mcp.service";
import { runFlow, nonNativePieces, type FlowContext, type FlowDefinition, type FlowStep } from "./flow-engine";

/* ---------- catalog reads ---------- */

export async function listTemplates(opts: { category?: string; q?: string }) {
  const where: Prisma.MarketplaceTemplateWhereInput = {};
  if (opts.category) where.category = opts.category;
  if (opts.q) {
    where.OR = [
      { name: { contains: opts.q, mode: "insensitive" } },
      { description: { contains: opts.q, mode: "insensitive" } },
      { tags: { has: opts.q.toLowerCase() } },
    ];
  }
  return prisma.marketplaceTemplate.findMany({ where, orderBy: [{ category: "asc" }, { name: "asc" }] });
}

export async function listCategories(): Promise<string[]> {
  const rows = await prisma.marketplaceTemplate.findMany({
    where: { category: { not: null } },
    distinct: ["category"],
    select: { category: true },
    orderBy: { category: "asc" },
  });
  return rows.map((r) => r.category!).filter(Boolean);
}

export async function getTemplate(id: string) {
  const t = await prisma.marketplaceTemplate.findUnique({ where: { id } });
  if (!t) throw notFound();
  return t;
}

/* ---------- install: template → native Flow + trigger ---------- */

/** The trigger source/provider follow the flow's trigger piece. */
function sourceForPiece(piece: string | undefined): { source: TriggerType; provider: HookProvider } {
  switch (piece) {
    case "github":
      return { source: TriggerType.GITHUB, provider: HookProvider.GITHUB };
    case "gmail":
      return { source: TriggerType.GMAIL, provider: HookProvider.GMAIL };
    case "slack":
      return { source: TriggerType.SLACK, provider: HookProvider.SLACK };
    default:
      return { source: TriggerType.WEBHOOK, provider: HookProvider.GENERIC };
  }
}

/**
 * Installs a template into a workspace: creates a native `Flow` and the trigger
 * that fires it (a `TriggerSchedule` for cron templates, otherwise a
 * `TriggerHook` that reuses the signed webhook ingress). Both trigger types
 * carry `flowId`, so the existing ingress/scheduler runs the flow.
 */
export async function installTemplate(
  tenantId: string,
  opts: { workspaceId: string; templateId: string; name?: string },
) {
  const template = await getTemplate(opts.templateId);
  const definition = template.definition as unknown as FlowDefinition;
  const flowName = opts.name?.trim() || template.name;
  // Short suffix keeps the trigger name unique per workspace on repeat installs.
  const suffix = randomBytes(3).toString("hex");
  const triggerName = `${flowName} (${suffix})`.slice(0, 50);

  try {
    return await prisma.$transaction(async (tx) => {
      const flow = await tx.flow.create({
        data: {
          tenantId,
          workspaceId: opts.workspaceId,
          name: flowName,
          description: template.description,
          definition: template.definition as object,
          templateId: template.id,
        },
      });

      if (definition.trigger?.type === "cron") {
        const settings = definition.trigger.settings ?? {};
        const cron = typeof settings.cron === "string" ? settings.cron : "0 9 * * *";
        const timezone = typeof settings.timezone === "string" ? settings.timezone : "UTC";
        const schedule = await tx.triggerSchedule.create({
          data: {
            tenantId,
            workspaceId: opts.workspaceId,
            flowId: flow.id,
            name: triggerName,
            cron,
            timezone,
            input: "{{payload}}",
          },
        });
        return { flow, trigger: { kind: "schedule" as const, id: schedule.id, name: schedule.name } };
      }

      const { source, provider } = sourceForPiece(definition.trigger?.piece);
      const hook = await tx.triggerHook.create({
        data: {
          tenantId,
          workspaceId: opts.workspaceId,
          flowId: flow.id,
          name: triggerName,
          source,
          provider,
          inputTemplate: "{{payload}}",
          token: `wht_${randomBytes(24).toString("base64url")}`,
        },
      });
      return { flow, trigger: { kind: "hook" as const, id: hook.id, name: hook.name, token: hook.token } };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "NAME_TAKEN", "An automation with this name already exists.");
    }
    throw err;
  }
}

/* ---------- flow reads ---------- */

export async function listFlows(tenantId: string, workspaceId?: string) {
  return prisma.flow.findMany({
    where: { tenantId, ...(workspaceId ? { workspaceId } : {}) },
    orderBy: { createdAt: "desc" },
  });
}

export async function getFlow(tenantId: string, flowId: string) {
  const flow = await prisma.flow.findFirst({ where: { id: flowId, tenantId } });
  if (!flow) throw notFound();
  return flow;
}

export async function listFlowRuns(tenantId: string, flowId: string) {
  await getFlow(tenantId, flowId);
  return prisma.flowRun.findMany({ where: { flowId, tenantId }, orderBy: { createdAt: "desc" }, take: 50 });
}

/**
 * Uninstall a flow. Its FlowRuns cascade; any hooks/schedules that pointed at it
 * are detached first (their `flowId` is a loose reference, not an FK) so a
 * deleted flow can never be dispatched by a lingering trigger.
 */
export async function deleteFlow(tenantId: string, flowId: string): Promise<void> {
  await getFlow(tenantId, flowId); // tenant-scoped 404 if not ours
  // One transaction so a failed delete can't leave hooks/schedules detached
  // (flowId null) while the flow row still exists.
  await prisma.$transaction([
    prisma.triggerHook.updateMany({ where: { tenantId, flowId }, data: { flowId: null } }),
    prisma.triggerSchedule.updateMany({ where: { tenantId, flowId }, data: { flowId: null } }),
    prisma.flow.delete({ where: { id: flowId } }),
  ]);
}

const MAX_FLOW_STEPS = 200; // total across the whole tree
const MAX_FLOW_DEPTH = 5; // branch/loop nesting

/** Rejects a malformed flow definition before it reaches the engine. */
function assertValidDefinition(def: FlowDefinition): void {
  if (!def || typeof def !== "object" || !def.trigger) {
    throw new HttpError(400, "INVALID_FLOW", "A flow needs a trigger.");
  }
  if (!Array.isArray(def.steps) || def.steps.length === 0) {
    throw new HttpError(400, "INVALID_FLOW", "A flow needs at least one step.");
  }
  // Every step (incl. branch/loop children, at any depth) needs a non-empty id
  // and piece; ids must be unique across the WHOLE tree (they share one
  // `ctx.steps` namespace at runtime), and nested groups must be real arrays.
  // Depth + total-count caps stop a hostile definition from overflowing the
  // recursion or the engine.
  const ids = new Set<string>();
  let total = 0;
  const walk = (steps: unknown, depth: number): void => {
    if (!Array.isArray(steps)) {
      throw new HttpError(400, "INVALID_FLOW", "Step groups must be arrays.");
    }
    if (depth > MAX_FLOW_DEPTH) {
      throw new HttpError(400, "INVALID_FLOW", `Steps nest too deep (max ${MAX_FLOW_DEPTH}).`);
    }
    for (const s of steps as FlowStep[]) {
      if (++total > MAX_FLOW_STEPS) {
        throw new HttpError(400, "INVALID_FLOW", `A flow can have at most ${MAX_FLOW_STEPS} steps.`);
      }
      if (!s || typeof s.id !== "string" || s.id.trim() === "") {
        throw new HttpError(400, "INVALID_FLOW", "Every step needs an id.");
      }
      if (typeof s.piece !== "string" || s.piece.trim() === "") {
        throw new HttpError(400, "INVALID_FLOW", `Step "${s.id}" needs a piece.`);
      }
      if (ids.has(s.id)) {
        throw new HttpError(400, "INVALID_FLOW", `Duplicate step id "${s.id}".`);
      }
      ids.add(s.id);
      if (s.branches?.whenTrue !== undefined) walk(s.branches.whenTrue, depth + 1);
      if (s.branches?.whenFalse !== undefined) walk(s.branches.whenFalse, depth + 1);
      if (s.loop !== undefined) walk(s.loop, depth + 1);
    }
  };
  walk(def.steps, 0);
}

/** Build a brand-new flow from scratch (not from a template). */
export async function createFlow(
  tenantId: string,
  input: { workspaceId: string; name: string; description?: string | null; definition: FlowDefinition }
) {
  const ws = await prisma.workspace.findFirst({
    where: { id: input.workspaceId, tenantId },
    select: { id: true },
  });
  if (!ws) throw notFound();
  assertValidDefinition(input.definition);
  return prisma.flow.create({
    data: {
      tenantId,
      workspaceId: input.workspaceId,
      name: input.name,
      description: input.description ?? null,
      definition: input.definition as unknown as Prisma.InputJsonValue,
    },
  });
}

/** Edit an installed flow's name/description/definition. */
export async function updateFlow(
  tenantId: string,
  flowId: string,
  input: { name?: string; description?: string | null; definition?: FlowDefinition }
) {
  await getFlow(tenantId, flowId); // tenant-scoped 404 if not ours
  if (input.definition) assertValidDefinition(input.definition);
  return prisma.flow.update({
    where: { id: flowId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.definition ? { definition: input.definition as unknown as Prisma.InputJsonValue } : {}),
    },
  });
}

/* ---------- execution ---------- */

/**
 * The `agent` bridge: an agent step (or an unimplemented piece) enqueues a real
 * Arken run on an agent in the flow's workspace and returns a reference. The
 * run executes asynchronously on Arken's queue — the synchronous flow does not
 * block on it, so downstream steps receive the reference, not the agent's final
 * output (a documented v1 semantic). Failures degrade softly so native steps
 * still complete.
 */
/**
 * Decommission-readiness for a tenant's Activepieces container: scans the
 * tenant's ENABLED flows and returns the piece slugs that still can't run
 * natively (they fall to the agent bridge / AP). `ready` (no blockers) means the
 * tenant's flows all run on the native engine, so its per-tenant AP container
 * can be safely stopped. Read-only.
 */
export async function analyzeApDependence(tenantId: string): Promise<{
  ready: boolean;
  flowsScanned: number;
  blockingPieces: string[];
}> {
  const flows = await prisma.flow.findMany({
    where: { tenantId, enabled: true },
    select: { definition: true },
  });
  const blockers = new Set<string>();
  for (const f of flows) {
    for (const p of nonNativePieces(f.definition as unknown as FlowDefinition)) blockers.add(p);
  }
  return {
    ready: blockers.size === 0,
    flowsScanned: flows.length,
    blockingPieces: [...blockers].sort(),
  };
}

function makeRunAgent(tenantId: string, workspaceId: string) {
  return async (input: {
    agentId?: string;
    task: string;
    maxRounds?: number;
    ctx: FlowContext;
  }): Promise<unknown> => {
    try {
      let agentId = input.agentId;
      if (!agentId) {
        const agent = await prisma.agent.findFirst({ where: { tenantId, workspaceId }, orderBy: { createdAt: "asc" } });
        agentId = agent?.id;
      }
      if (!agentId) return { dispatched: false, reason: "no agent available in this workspace" };
      const { run } = await createRun(tenantId, {
        workspaceId,
        agentId,
        input: input.task,
        maxRounds: input.maxRounds,
      });
      return { dispatched: true, runId: run.id, agentId };
    } catch (err) {
      logger.warn({ err }, "flow agent bridge failed to dispatch a run");
      return { dispatched: false, reason: err instanceof Error ? err.message : "dispatch failed" };
    }
  };
}

/** Executes a flow now against a (test or real) trigger payload; records a FlowRun. */
export async function runFlowNow(tenantId: string, flowId: string, trigger: unknown) {
  const flow = await getFlow(tenantId, flowId);
  const definition = flow.definition as unknown as FlowDefinition;

  const started = await prisma.flowRun.create({
    data: { flowId: flow.id, tenantId, status: FlowRunStatus.RUNNING, trigger: (trigger ?? {}) as object, startedAt: new Date() },
  });

  const result = await runFlow(definition, trigger ?? {}, {
    runAgent: makeRunAgent(tenantId, flow.workspaceId),
    log: (msg) => logger.info({ flowId: flow.id }, `[flow] ${msg}`),
    // Native app auth: an `http` step with `connection: "github"` gets the
    // workspace's stored OAuth token injected — no Activepieces at runtime.
    resolveConnectionToken: (ref) => resolveWorkspaceConnectionToken(tenantId, flow.workspaceId, ref),
    // Named app actions (github.create_issue, …) run via the shared provider
    // executors with the workspace's stored token — also AP-free.
    runAppAction: (provider, action, inputs) =>
      runWorkspaceAppAction(tenantId, flow.workspaceId, provider, action, inputs),
  });

  const flowRun = await prisma.flowRun.update({
    where: { id: started.id },
    data: {
      status: result.status === "SUCCEEDED" ? FlowRunStatus.SUCCEEDED : FlowRunStatus.FAILED,
      steps: result.steps as object,
      output: (result.output ?? null) as Prisma.InputJsonValue,
      error: result.error ?? null,
      finishedAt: new Date(),
    },
  });

  // Fail loudly: a failed flow (often a broken integration — Slack 404, GitHub
  // 401) must notify the owner, not just leave a FlowRun row nobody checks.
  if (result.status !== "SUCCEEDED") {
    const failedStep = result.steps.find((s) => s.status === "FAILED");
    await notifyWorkspaceOwner(
      flow.workspaceId,
      `Flow "${flow.name}" failed`,
      `${failedStep ? `Step "${failedStep.id}" (${failedStep.piece}): ` : ""}${result.error ?? "Unknown error"}`
    ).catch(() => undefined);
  }

  return flowRun;
}
