import { Prisma, RunStatus, TriggerRun, TriggerRunStatus, TriggerType, WorkflowExecutionStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { notifyWorkspaceOwner } from "../services/notification.service";

/**
 * TriggerRun ingestion — the write path for the admin observability layer.
 * Every dispatched trigger is recorded here BEFORE any execution; admin routes
 * read exclusively from this table, never from the Trigger.dev API.
 */

const SECRET_KEY_RE = /token|secret|authorization|password|apikey|api_key|credential/i;
const MAX_SUMMARY_BYTES = 16 * 1024;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = SECRET_KEY_RE.test(key) && typeof v === "string" ? "[REDACTED]" : redact(v, depth + 1);
  }
  return out;
}

export function summarizePayload(payload: unknown): Prisma.InputJsonValue {
  const redacted = redact(payload ?? {});
  const json = JSON.stringify(redacted);
  if (json.length <= MAX_SUMMARY_BYTES) return redacted as Prisma.InputJsonValue;
  return { truncated: true, preview: json.slice(0, MAX_SUMMARY_BYTES - 100) };
}

export interface RecordTriggerInput {
  tenantId: string;
  workspaceId: string;
  agentId?: string;
  triggerType: TriggerType;
  source: string;
  dispatchKey: string;
  payload: unknown;
  hookId?: string;
  scheduleId?: string;
}

/** Idempotent on dispatchKey — replays return the existing row. */
export async function recordPendingTrigger(input: RecordTriggerInput): Promise<TriggerRun> {
  const existing = await prisma.triggerRun.findUnique({
    where: { dispatchKey: input.dispatchKey },
  });
  if (existing) return existing;

  try {
    return await prisma.triggerRun.create({
      data: {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        agentId: input.agentId ?? null,
        triggerType: input.triggerType,
        source: input.source,
        dispatchKey: input.dispatchKey,
        payloadSummary: summarizePayload(input.payload),
        hookId: input.hookId ?? null,
        scheduleId: input.scheduleId ?? null,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const replay = await prisma.triggerRun.findUnique({
        where: { dispatchKey: input.dispatchKey },
      });
      if (replay) return replay;
    }
    throw err;
  }
}

export async function markTriggerRunning(
  triggerRunId: string,
  attempt: number,
  extRunId?: string
): Promise<TriggerRun | null> {
  const existing = await prisma.triggerRun.findUnique({ where: { id: triggerRunId } });
  if (!existing) return null;
  return prisma.triggerRun.update({
    where: { id: triggerRunId },
    data: {
      status: TriggerRunStatus.RUNNING,
      retryCount: Math.max(existing.retryCount, attempt - 1),
      startedAt: existing.startedAt ?? new Date(),
      ...(extRunId ? { extRunId } : {}),
      errorMessage: null,
    },
  });
}

export async function setTriggerExtRunId(triggerRunId: string, extRunId: string): Promise<void> {
  await prisma.triggerRun
    .update({ where: { id: triggerRunId }, data: { extRunId } })
    .catch((err) => logger.warn({ err, triggerRunId }, "failed to store ext run id"));
}

export async function failTrigger(triggerRunId: string, message: string): Promise<void> {
  await prisma.triggerRun
    .update({
      where: { id: triggerRunId },
      data: {
        status: TriggerRunStatus.FAILED,
        errorMessage: message.slice(0, 2000),
        finishedAt: new Date(),
      },
    })
    .catch((err) => logger.error({ err, triggerRunId }, "failed to mark trigger failed"));
}

/** Called by the workflow engine when a trigger-linked execution finishes. */
export async function completeTriggerFromExecution(
  triggerRunId: string,
  execStatus: WorkflowExecutionStatus,
  errorMessage: string | null
): Promise<void> {
  const status =
    execStatus === WorkflowExecutionStatus.SUCCEEDED
      ? TriggerRunStatus.SUCCESS
      : execStatus === WorkflowExecutionStatus.CANCELLED
        ? TriggerRunStatus.CANCELLED
        : TriggerRunStatus.FAILED;
  await prisma.triggerRun
    .update({
      where: { id: triggerRunId },
      data: {
        status,
        errorMessage: errorMessage?.slice(0, 2000) ?? null,
        finishedAt: new Date(),
      },
    })
    .catch((err) => logger.error({ err, triggerRunId }, "failed to complete trigger run"));
}

/** Called by the run pipeline when a trigger-linked run reaches a terminal state. */
export async function completeTriggerFromRun(
  triggerRunId: string,
  runStatus: RunStatus,
  errorMessage: string | null
): Promise<void> {
  const status =
    runStatus === RunStatus.SUCCEEDED
      ? TriggerRunStatus.SUCCESS
      : runStatus === RunStatus.CANCELLED
        ? TriggerRunStatus.CANCELLED
        : TriggerRunStatus.FAILED;
  const row = await prisma.triggerRun
    .update({
      where: { id: triggerRunId },
      data: {
        status,
        errorMessage: errorMessage?.slice(0, 2000) ?? null,
        finishedAt: new Date(),
      },
    })
    .catch((err) => {
      logger.error({ err, triggerRunId }, "failed to complete trigger run");
      return null;
    });
  if (row) await notifyTrigger(row.workspaceId, row.source, status, errorMessage);
}

async function notifyTrigger(
  workspaceId: string,
  source: string,
  status: TriggerRunStatus,
  errorMessage: string | null
): Promise<void> {
  if (status === TriggerRunStatus.SUCCESS) {
    await notifyWorkspaceOwner(workspaceId, `Trigger "${source}" ran successfully`, "");
  } else if (status === TriggerRunStatus.FAILED) {
    await notifyWorkspaceOwner(
      workspaceId,
      `Trigger "${source}" failed`,
      errorMessage ?? "See the run for details."
    );
  }
}
