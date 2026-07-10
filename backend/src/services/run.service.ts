import { MeterKind, Prisma, Run, RunStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { HttpError, notFound } from "../middleware/error";
import { getAgent } from "./agent.service";
import { getWorkspace } from "./workspace.service";
import { enqueueRun, requestCancel } from "../queue/runner";
import { assertRunAllowed, recordUsage } from "../billing/metering";
import { assertTenantVerified } from "./user.service";

export interface PublicRun {
  id: string;
  workspaceId: string;
  agentId: string;
  agentName?: string;
  workspaceName?: string;
  status: RunStatus;
  input: string;
  output: string | null;
  errorMessage: string | null;
  exitCode: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  trigger?: { id: string; source: string; triggerType: string } | null;
  rerunOfRunId: string | null;
  rerunOfAgentName: string | null;
}

type RunWithNames = Run & {
  agent?: { name: string } | null;
  workspace?: { name: string } | null;
  triggerRun?: { id: string; source: string; triggerType: string } | null;
  rerunOf?: { agent?: { name: string } | null } | null;
};

export function toPublicRun(run: RunWithNames): PublicRun {
  return {
    id: run.id,
    workspaceId: run.workspaceId,
    agentId: run.agentId,
    agentName: run.agent?.name,
    workspaceName: run.workspace?.name,
    status: run.status,
    input: run.input,
    output: run.output,
    errorMessage: run.errorMessage,
    exitCode: run.exitCode,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    costUsd: Number(run.costUsd),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    createdAt: run.createdAt.toISOString(),
    trigger: run.triggerRun
      ? {
          id: run.triggerRun.id,
          source: run.triggerRun.source,
          triggerType: run.triggerRun.triggerType,
        }
      : null,
    rerunOfRunId: run.rerunOfRunId,
    rerunOfAgentName: run.rerunOf?.agent?.name ?? null,
  };
}

export async function createRun(
  tenantId: string,
  input: {
    workspaceId: string;
    agentId: string;
    input: string;
    timeoutMs?: number;
    /** Task-scoped agent-loop budget — only ever tightens the plan cap. */
    maxRounds?: number;
    idempotencyKey?: string;
    rerunOfRunId?: string;
  }
): Promise<{ run: PublicRun; replayed: boolean }> {
  const workspace = await getWorkspace(tenantId, input.workspaceId); // 404 cross-tenant
  const agent = await getAgent(tenantId, input.agentId);
  if (agent.workspaceId !== workspace.id) {
    throw new HttpError(422, "VALIDATION_ERROR", "Agent does not belong to this workspace.");
  }

  const timeoutMs = Math.min(
    input.timeoutMs ?? config.RUN_DEFAULT_TIMEOUT_MS,
    config.RUN_MAX_TIMEOUT_MS
  );

  // Idempotency: replaying the same key returns the original run.
  if (input.idempotencyKey) {
    const existing = await prisma.run.findFirst({
      where: { tenantId, idempotencyKey: input.idempotencyKey },
      include: { rerunOf: { select: { agent: { select: { name: true } } } } },
    });
    if (existing) return { run: toPublicRun(existing), replayed: true };
  }

  // Billing quota gate (Phase 2): no-op unless BILLING_ENFORCE_QUOTAS is on.
  // Placed after the idempotency replay so retries of an admitted run are never
  // rejected, and before creation so nothing is queued that cannot be billed.
  await assertRunAllowed(tenantId);

  // Email-verification gate (no-op unless EMAIL_VERIFICATION_ENFORCED is on):
  // an unverified tenant owner cannot spend metered agent time.
  await assertTenantVerified(tenantId);

  // Rerun lineage must reference a run in THIS tenant — never let a caller
  // link a run to another tenant's run id via the self-relation.
  let rerunOfRunId: string | null = null;
  if (input.rerunOfRunId) {
    const source = await prisma.run.findFirst({
      where: { id: input.rerunOfRunId, tenantId },
      select: { id: true },
    });
    if (!source) {
      throw new HttpError(422, "VALIDATION_ERROR", "The run to rerun was not found.");
    }
    rerunOfRunId = source.id;
  }

  let run: RunWithNames;
  try {
    run = await prisma.run.create({
      data: {
        tenantId,
        workspaceId: workspace.id,
        agentId: agent.id,
        status: RunStatus.QUEUED,
        input: input.input,
        idempotencyKey: input.idempotencyKey ?? null,
        rerunOfRunId,
      },
      include: { rerunOf: { select: { agent: { select: { name: true } } } } },
    });
  } catch (err) {
    // Concurrent replay of the same idempotency key.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002" &&
      input.idempotencyKey
    ) {
      const existing = await prisma.run.findFirst({
        where: { tenantId, idempotencyKey: input.idempotencyKey },
        include: { rerunOf: { select: { agent: { select: { name: true } } } } },
      });
      if (existing) return { run: toPublicRun(existing), replayed: true };
    }
    throw err;
  }

  // Enqueue BEFORE metering: if the durable queue is unreachable we fail the
  // run closed and return a hard error, so the client never sees a QUEUED run
  // that will never execute, and the tenant is not billed for it.
  try {
    await enqueueRun(run.id, tenantId, timeoutMs, input.maxRounds);
  } catch {
    await prisma.run
      .update({
        where: { id: run.id },
        data: {
          status: RunStatus.FAILED,
          errorMessage: "Could not queue the run (queue unavailable).",
          finishedAt: new Date(),
        },
      })
      .catch(() => undefined);
    throw new HttpError(503, "QUEUE_UNAVAILABLE", "The run could not be queued. Please retry.");
  }

  // RUNS meter (top-level runs only; workflow steps + delegated children are
  // metered for compute in the runner, not counted against the run quota).
  // Recorded only after a successful enqueue so a dropped run is never billed.
  await recordUsage({ tenantId, meter: MeterKind.RUNS, quantity: 1, idempotencyKey: `run:${run.id}` });

  return { run: toPublicRun(run), replayed: false };
}

export async function listRuns(
  tenantId: string,
  filters: {
    workspaceId?: string;
    status?: RunStatus;
    cursor?: string;
    limit: number;
  }
): Promise<{ runs: PublicRun[]; nextCursor: string | null }> {
  const rows = await prisma.run.findMany({
    where: {
      tenantId,
      ...(filters.workspaceId ? { workspaceId: filters.workspaceId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    },
    include: {
      agent: { select: { name: true } },
      workspace: { select: { name: true } },
      rerunOf: { select: { agent: { select: { name: true } } } },
    },
    orderBy: { createdAt: "desc" },
    take: filters.limit + 1,
    ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > filters.limit;
  const page = hasMore ? rows.slice(0, filters.limit) : rows;
  return {
    runs: page.map(toPublicRun),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  };
}

export async function getRun(tenantId: string, id: string): Promise<PublicRun> {
  const run = await prisma.run.findFirst({
    where: { id, tenantId },
    include: {
      agent: { select: { name: true } },
      workspace: { select: { name: true } },
      triggerRun: { select: { id: true, source: true, triggerType: true } },
      rerunOf: { select: { agent: { select: { name: true } } } },
    },
  });
  if (!run) throw notFound();
  return toPublicRun(run);
}

export async function cancelRun(tenantId: string, id: string): Promise<PublicRun> {
  const run = await prisma.run.findFirst({ where: { id, tenantId } });
  if (!run) throw notFound();

  if (run.status !== RunStatus.QUEUED && run.status !== RunStatus.RUNNING) {
    throw new HttpError(409, "INVALID_STATE", `Run is already ${run.status}.`);
  }

  await requestCancel(run.id);
  const updated = await prisma.run.findFirst({
    where: { id, tenantId },
    include: {
      agent: { select: { name: true } },
      workspace: { select: { name: true } },
      triggerRun: { select: { id: true, source: true, triggerType: true } },
      rerunOf: { select: { agent: { select: { name: true } } } },
    },
  });
  return toPublicRun(updated as RunWithNames);
}
