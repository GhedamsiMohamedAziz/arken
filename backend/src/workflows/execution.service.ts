import {
  ApprovalStatus,
  Prisma,
  Run,
  RunKind,
  RunStatus,
  WorkflowExecution,
  WorkflowExecutionStatus,
} from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { HttpError, notFound } from "../middleware/error";
import { assertRunAllowed } from "../billing/metering";
import { enqueueWork, executeRunNow, requestCancel } from "../queue/runner";
import { completeTriggerFromExecution } from "../triggerdev/ingest.service";
import { renderTemplate } from "./template";
import { ensureAgentForType, getWorkflow } from "./workflow.service";
import { stopWorkspaceIfIdle } from "../services/workspace.service";
import {
  notifyApprovalRequested,
  notifyWorkspaceOwner,
} from "../services/notification.service";

export interface StepRunSummary {
  runId: string;
  stepOrder: number;
  agentName: string;
  agentType: string;
  status: RunStatus;
  output: string | null;
  errorMessage: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface PublicExecution {
  id: string;
  workflowId: string;
  workflowName?: string;
  workspaceId: string;
  status: WorkflowExecutionStatus;
  currentStepOrder: number | null;
  input: string;
  output: string | null;
  errorMessage: string | null;
  failedStepOrder: number | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  steps?: StepRunSummary[];
}

type ExecutionWithName = WorkflowExecution & { workflow?: { name: string } | null };

export function toPublicExecution(
  exec: ExecutionWithName,
  steps?: StepRunSummary[]
): PublicExecution {
  return {
    id: exec.id,
    workflowId: exec.workflowId,
    workflowName: exec.workflow?.name,
    workspaceId: exec.workspaceId,
    status: exec.status,
    currentStepOrder: exec.currentStepOrder,
    input: exec.input,
    output: exec.output,
    errorMessage: exec.errorMessage,
    failedStepOrder: exec.failedStepOrder,
    totalInputTokens: exec.totalInputTokens,
    totalOutputTokens: exec.totalOutputTokens,
    totalCostUsd: Number(exec.totalCostUsd),
    startedAt: exec.startedAt?.toISOString() ?? null,
    finishedAt: exec.finishedAt?.toISOString() ?? null,
    createdAt: exec.createdAt.toISOString(),
    ...(steps ? { steps } : {}),
  };
}

/* Cancellation flags for running executions (P1). */
const cancelFlags = new Set<string>();

export async function createExecution(
  tenantId: string,
  workflowId: string,
  input: { input: string; idempotencyKey?: string; triggerRunId?: string }
): Promise<{ execution: PublicExecution; replayed: boolean }> {
  const workflow = await getWorkflow(tenantId, workflowId); // 404 cross-tenant
  if (workflow.steps.length === 0) {
    throw new HttpError(422, "VALIDATION_ERROR", "Workflow has no steps.");
  }

  // Quota gate (Phase 2): every step creates a Run — check BEFORE the
  // execution is admitted. No-op unless BILLING_ENFORCE_QUOTAS is on.
  await assertRunAllowed(tenantId);

  if (input.idempotencyKey) {
    const existing = await prisma.workflowExecution.findFirst({
      where: { tenantId, idempotencyKey: input.idempotencyKey },
    });
    if (existing) return { execution: toPublicExecution(existing), replayed: true };
  }

  let exec: WorkflowExecution;
  try {
    exec = await prisma.workflowExecution.create({
      data: {
        tenantId,
        workspaceId: workflow.workspaceId,
        workflowId: workflow.id,
        status: WorkflowExecutionStatus.PENDING,
        input: input.input,
        idempotencyKey: input.idempotencyKey ?? null,
        triggerRunId: input.triggerRunId ?? null,
      },
    });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002" &&
      input.idempotencyKey
    ) {
      const existing = await prisma.workflowExecution.findFirst({
        where: { tenantId, idempotencyKey: input.idempotencyKey },
      });
      if (existing) return { execution: toPublicExecution(existing), replayed: true };
    }
    throw err;
  }

  // One tenant queue slot for the whole execution (§3.5).
  enqueueWork(tenantId, `workflow-execution:${exec.id}`, () => runExecution(exec.id));
  return { execution: toPublicExecution(exec), replayed: false };
}

const APPROVAL_TTL_MS = 24 * 60 * 60_000;

async function runExecution(
  executionId: string,
  opts: { resume?: boolean; retry?: boolean } = {}
): Promise<void> {
  const exec = await prisma.workflowExecution.findUnique({
    where: { id: executionId },
    include: { workflow: { include: { steps: true } } },
  });
  // Resume continues an approval-paused run (WAITING_APPROVAL); retry re-runs a
  // FAILED run that was reset to PENDING. Both skip already-succeeded steps.
  const expectedStatus = opts.resume
    ? WorkflowExecutionStatus.WAITING_APPROVAL
    : WorkflowExecutionStatus.PENDING;
  if (!exec || exec.status !== expectedStatus) return;
  const continuing = Boolean(opts.resume || opts.retry);

  const log = logger.child({
    tenantId: exec.tenantId,
    workspaceId: exec.workspaceId,
    executionId,
  });

  const steps = [...exec.workflow.steps].sort((a, b) => a.order - b.order);
  const deadline = Date.now() + config.WORKFLOW_MAX_DURATION_MIN * 60_000;

  let finalStatus: WorkflowExecutionStatus = WorkflowExecutionStatus.FAILED;
  let output: string | null = null;
  let errorMessage: string | null = null;
  let failedStepOrder: number | null = null;
  // Set when the execution parks on a human approval — the finally block must
  // NOT finalize in that case; approve/reject/expiry owns the next transition.
  let pausedForApproval = false;

  await prisma.workflowExecution.update({
    where: { id: executionId },
    data: {
      status: WorkflowExecutionStatus.RUNNING,
      ...(continuing ? {} : { startedAt: new Date() }),
    },
  });

  // On resume/retry, already-succeeded steps are skipped. Keep each done step's
  // OUTPUT keyed by order so the chained {{previous.output}} can be rebuilt
  // POSITIONALLY — a conditional step (C4) may have skipped a middle step, so
  // doneOrders isn't necessarily a contiguous prefix and a single "last output"
  // seed would make later conditional steps re-evaluate against the wrong value.
  const doneOrders = new Set<number>();
  const doneOutputs = new Map<number, string>();
  if (continuing) {
    const doneRuns = await prisma.run.findMany({
      where: { workflowExecutionId: executionId, status: RunStatus.SUCCEEDED },
      select: { stepOrder: true, output: true },
    });
    for (const r of doneRuns)
      if (r.stepOrder !== null) {
        doneOrders.add(r.stepOrder);
        doneOutputs.set(r.stepOrder, r.output ?? "");
      }
  }

  try {
    let previousOutput = "";

    for (const step of steps) {
      if (doneOrders.has(step.order)) {
        // Rebuild the chain as we pass a done step so every later step (incl.
        // conditional ones) sees the same previous output it saw originally.
        previousOutput = doneOutputs.get(step.order) ?? previousOutput;
        continue;
      }

      // Conditional step (C4): skip when the predicate is false; the chained
      // {{previous.output}} carries through unchanged to the next step.
      if (step.condition && !evalStepCondition(step.condition, { input: exec.input, previousOutput })) {
        log.info({ stepOrder: step.order }, "workflow step skipped (condition false)");
        continue;
      }

      if (cancelFlags.has(executionId)) {
        finalStatus = WorkflowExecutionStatus.CANCELLED;
        errorMessage = "Cancelled by user.";
        break;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        finalStatus = WorkflowExecutionStatus.FAILED;
        errorMessage = `Workflow exceeded ${config.WORKFLOW_MAX_DURATION_MIN} minutes.`;
        failedStepOrder = step.order;
        break;
      }

      await prisma.workflowExecution.update({
        where: { id: executionId },
        data: { currentStepOrder: step.order },
      });

      const agent = await ensureAgentForType(exec.tenantId, exec.workspaceId, step.agentType);
      const rendered = renderTemplate(step.inputTemplate, {
        input: exec.input,
        previousOutput,
      });

      // Human-in-the-loop gate (B6): park the execution until an ADMIN+ decides.
      if (step.requiresApproval) {
        const decided = await prisma.approval.findFirst({
          where: {
            executionId,
            stepOrder: step.order,
            status: { in: [ApprovalStatus.PENDING, ApprovalStatus.APPROVED] },
          },
          orderBy: { createdAt: "desc" },
        });
        if (decided?.status !== ApprovalStatus.APPROVED) {
          if (!decided) {
            const approval = await prisma.approval.create({
              data: {
                tenantId: exec.tenantId,
                workspaceId: exec.workspaceId,
                title: `Approve step ${step.order} of workflow "${exec.workflow.name}"`,
                context: {
                  workflowId: exec.workflowId,
                  workflowName: exec.workflow.name,
                  stepOrder: step.order,
                  agentType: step.agentType,
                  inputPreview: rendered.slice(0, 500),
                },
                expiresAt: new Date(Date.now() + APPROVAL_TTL_MS),
                executionId,
                stepOrder: step.order,
              },
            });
            await notifyApprovalRequested(
              exec.workspaceId,
              approval.title,
              `Workflow "${exec.workflow.name}" is paused and waiting for approval of step ${step.order} (${step.agentType}). It expires in 24 hours.`
            );
            log.info({ approvalId: approval.id, stepOrder: step.order }, "approval requested");
          }
          pausedForApproval = true;
          await prisma.workflowExecution.update({
            where: { id: executionId },
            data: {
              status: WorkflowExecutionStatus.WAITING_APPROVAL,
              currentStepOrder: step.order,
            },
          });
          return; // slot released; approve/reject/expiry drives what happens next
        }
      }

      const run = await prisma.run.create({
        data: {
          tenantId: exec.tenantId,
          workspaceId: exec.workspaceId,
          agentId: agent.id,
          status: RunStatus.QUEUED,
          input: rendered,
          kind: RunKind.WORKFLOW_STEP,
          workflowExecutionId: executionId,
          stepOrder: step.order,
        },
      });

      const stepTimeout = Math.min(config.RUN_DEFAULT_TIMEOUT_MS, remaining);
      log.info({ runId: run.id, stepOrder: step.order }, "workflow step starting");
      await executeRunNow(run.id, stepTimeout);

      const finished = (await prisma.run.findUnique({ where: { id: run.id } })) as Run;
      if (finished.status === RunStatus.SUCCEEDED) {
        previousOutput = finished.output ?? "";
        continue;
      }

      // Fail-fast (§3.3)
      finalStatus =
        finished.status === RunStatus.CANCELLED || cancelFlags.has(executionId)
          ? WorkflowExecutionStatus.CANCELLED
          : WorkflowExecutionStatus.FAILED;
      errorMessage =
        finished.errorMessage ?? `Step ${step.order} ended with status ${finished.status}.`;
      failedStepOrder = step.order;
      break;
    }

    if (
      failedStepOrder === null &&
      finalStatus !== WorkflowExecutionStatus.CANCELLED &&
      errorMessage === null
    ) {
      finalStatus = WorkflowExecutionStatus.SUCCEEDED;
      output = steps.length > 0 ? await lastStepOutput(executionId) : "";
    }
  } catch (err) {
    finalStatus = WorkflowExecutionStatus.FAILED;
    errorMessage = err instanceof Error ? err.message.slice(0, 2000) : "Execution failed.";
    log.error({ err }, "workflow execution error");
  } finally {
    // Aggregate totals from the step runs (§3.4).
    const totals = await prisma.run.aggregate({
      where: { workflowExecutionId: executionId },
      _sum: { inputTokens: true, outputTokens: true, costUsd: true },
    });

    if (pausedForApproval) {
      // Parked on a human approval: the execution stays WAITING_APPROVAL and
      // approve/reject/expiry owns the next transition. Only refresh the
      // running totals so the UI shows the cost so far.
      await prisma.workflowExecution
        .update({
          where: { id: executionId },
          data: {
            totalInputTokens: totals._sum.inputTokens ?? 0,
            totalOutputTokens: totals._sum.outputTokens ?? 0,
            totalCostUsd: totals._sum.costUsd ?? new Prisma.Decimal(0),
          },
        })
        .catch((err) => log.error({ err }, "failed to persist paused execution totals"));
      log.info("workflow execution paused for approval (queue slot released)");
    } else {
    await prisma.workflowExecution
      .update({
        where: { id: executionId },
        data: {
          status: finalStatus,
          output,
          errorMessage,
          failedStepOrder,
          currentStepOrder: null,
          totalInputTokens: totals._sum.inputTokens ?? 0,
          totalOutputTokens: totals._sum.outputTokens ?? 0,
          totalCostUsd: totals._sum.costUsd ?? new Prisma.Decimal(0),
          finishedAt: new Date(),
        },
      })
      .catch((err) => log.error({ err }, "failed to persist execution result"));

    if (exec.triggerRunId) {
      await completeTriggerFromExecution(exec.triggerRunId, finalStatus, errorMessage);
    }
    if (config.STOP_WORKSPACE_AFTER_RUN) {
      await stopWorkspaceIfIdle(exec.workspaceId);
    }
    const wfName = exec.workflow.name;
    if (finalStatus === WorkflowExecutionStatus.SUCCEEDED) {
      await notifyWorkspaceOwner(exec.workspaceId, `Workflow "${wfName}" succeeded`,
        `All ${steps.length} steps completed.`);
    } else if (finalStatus === WorkflowExecutionStatus.FAILED) {
      await notifyWorkspaceOwner(exec.workspaceId, `Workflow "${wfName}" failed`,
        errorMessage ? `Step ${failedStepOrder ?? "?"}: ${errorMessage}` : "See the execution for details.");
    }
    cancelFlags.delete(executionId);
    log.info({ status: finalStatus }, "workflow execution finished");
    }
  }
}

/* ---------- Approvals: pause / resume (B6) ----------
 *
 * Architecture choice (v1): an approval must be able to wait up to 24h, so the
 * pause CANNOT hold a BullMQ slot (enqueueWork gives an execution exactly one
 * slot for its whole closure). Instead the execution is CUT at the gated step:
 * runExecution creates the Approval, flips the execution to WAITING_APPROVAL
 * and returns — the closure ends and the slot is released. approve() re-enters
 * through resumeExecution(), which enqueues a FRESH closure (same
 * `workflow-execution:<id>` label, same one-slot semantics as createExecution)
 * that skips the already-SUCCEEDED steps and rebuilds {{previous.output}} from
 * the last one. reject()/expiry finalize through failWaitingExecution().
 *
 * Known v1 limitation: if the process dies between approve() and the resumed
 * closure starting, the execution stays WAITING_APPROVAL (failOrphanWork only
 * covers PENDING/RUNNING); re-approving is not possible but the approval row
 * is APPROVED — an operator can re-trigger by restarting the workflow.
 */

/** Re-enqueues a WAITING_APPROVAL execution after its approval was granted. */
export async function resumeExecution(executionId: string): Promise<void> {
  const exec = await prisma.workflowExecution.findUnique({
    where: { id: executionId },
    select: { tenantId: true, status: true },
  });
  if (!exec || exec.status !== WorkflowExecutionStatus.WAITING_APPROVAL) return;
  enqueueWork(exec.tenantId, `workflow-execution:${executionId}`, () =>
    runExecution(executionId, { resume: true })
  );
}

/**
 * Finalizes a WAITING_APPROVAL execution as FAILED (approval rejected or
 * expired). Mirrors the terminal path of runExecution's finally block:
 * totals, trigger completion and owner notification.
 */
export async function failWaitingExecution(
  executionId: string,
  errorMessage: string
): Promise<void> {
  const exec = await prisma.workflowExecution.findUnique({
    where: { id: executionId },
    include: { workflow: { select: { name: true } } },
  });
  if (!exec || exec.status !== WorkflowExecutionStatus.WAITING_APPROVAL) return;

  const totals = await prisma.run.aggregate({
    where: { workflowExecutionId: executionId },
    _sum: { inputTokens: true, outputTokens: true, costUsd: true },
  });

  const res = await prisma.workflowExecution.updateMany({
    where: { id: executionId, status: WorkflowExecutionStatus.WAITING_APPROVAL },
    data: {
      status: WorkflowExecutionStatus.FAILED,
      errorMessage,
      failedStepOrder: exec.currentStepOrder,
      currentStepOrder: null,
      totalInputTokens: totals._sum.inputTokens ?? 0,
      totalOutputTokens: totals._sum.outputTokens ?? 0,
      totalCostUsd: totals._sum.costUsd ?? new Prisma.Decimal(0),
      finishedAt: new Date(),
    },
  });
  if (res.count === 0) return; // lost the race with a concurrent transition

  if (exec.triggerRunId) {
    await completeTriggerFromExecution(
      exec.triggerRunId,
      WorkflowExecutionStatus.FAILED,
      errorMessage
    ).catch(() => undefined);
  }
  await notifyWorkspaceOwner(
    exec.workspaceId,
    `Workflow "${exec.workflow.name}" failed`,
    `Step ${exec.currentStepOrder ?? "?"}: ${errorMessage}`
  );
  logger.info(
    { executionId, tenantId: exec.tenantId, errorMessage },
    "waiting execution failed (approval rejected/expired)"
  );
}

/**
 * Evaluate a step's skip predicate (C4). `source` picks the subject (the
 * previous step's output, or the workflow input); the operator compares it to
 * `value`. Unknown/malformed conditions default to "run" (true) — a bad
 * condition never silently drops a step.
 */
export function evalStepCondition(
  condition: unknown,
  ctx: { input: string; previousOutput: string }
): boolean {
  if (!condition || typeof condition !== "object") return true;
  const c = condition as { source?: string; operator?: string; value?: string };
  const subject = c.source === "input" ? ctx.input : ctx.previousOutput;
  const s = String(subject ?? "");
  const v = String(c.value ?? "");
  switch (c.operator) {
    case "contains":
      return s.toLowerCase().includes(v.toLowerCase());
    case "not_contains":
      return !s.toLowerCase().includes(v.toLowerCase());
    case "equals":
      return s.trim() === v.trim();
    case "not_equals":
      return s.trim() !== v.trim();
    case "is_empty":
      return s.trim() === "";
    case "is_not_empty":
      return s.trim() !== "";
    default:
      return true;
  }
}

async function lastStepOutput(executionId: string): Promise<string> {
  const last = await prisma.run.findFirst({
    where: { workflowExecutionId: executionId, status: RunStatus.SUCCEEDED },
    orderBy: { stepOrder: "desc" },
    select: { output: true },
  });
  return last?.output ?? "";
}

/* ---------- Reads ---------- */

async function stepSummaries(executionId: string): Promise<StepRunSummary[]> {
  const runs = await prisma.run.findMany({
    where: { workflowExecutionId: executionId },
    include: { agent: { select: { name: true, type: true } } },
    orderBy: { stepOrder: "asc" },
  });
  return runs.map((r) => ({
    runId: r.id,
    stepOrder: r.stepOrder ?? 0,
    agentName: r.agent.name,
    agentType: r.agent.type,
    status: r.status,
    output: r.output,
    errorMessage: r.errorMessage,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    costUsd: Number(r.costUsd),
    startedAt: r.startedAt?.toISOString() ?? null,
    finishedAt: r.finishedAt?.toISOString() ?? null,
  }));
}

export async function getExecution(tenantId: string, id: string): Promise<PublicExecution> {
  const exec = await prisma.workflowExecution.findFirst({
    where: { id, tenantId },
    include: { workflow: { select: { name: true } } },
  });
  if (!exec) throw notFound();
  return toPublicExecution(exec, await stepSummaries(exec.id));
}

export async function listExecutions(
  tenantId: string,
  filters: { workspaceId?: string; cursor?: string; limit: number }
): Promise<{ executions: PublicExecution[]; nextCursor: string | null }> {
  const rows = await prisma.workflowExecution.findMany({
    where: {
      tenantId,
      ...(filters.workspaceId ? { workspaceId: filters.workspaceId } : {}),
    },
    include: { workflow: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
    take: filters.limit + 1,
    ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
  });
  const hasMore = rows.length > filters.limit;
  const page = hasMore ? rows.slice(0, filters.limit) : rows;
  return {
    executions: page.map((e) => toPublicExecution(e)),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  };
}

/** Cancel [P1]: cancels the current step's run and skips the rest. */
/**
 * Retries a FAILED execution from its failed step: already-succeeded steps are
 * kept and skipped, and the run resumes at the step that failed. Only FAILED
 * executions can be retried.
 */
export async function retryExecution(tenantId: string, id: string): Promise<PublicExecution> {
  const exec = await prisma.workflowExecution.findFirst({ where: { id, tenantId } });
  if (!exec) throw notFound();
  if (exec.status !== WorkflowExecutionStatus.FAILED) {
    throw new HttpError(409, "INVALID_STATE", `Only failed executions can be retried (this one is ${exec.status}).`);
  }

  // The retry re-runs the remaining steps, each of which creates a Run.
  await assertRunAllowed(tenantId);

  // Reset to PENDING so runExecution({ retry }) admits it; completed step runs
  // are preserved and skipped.
  await prisma.workflowExecution.update({
    where: { id },
    data: {
      status: WorkflowExecutionStatus.PENDING,
      errorMessage: null,
      failedStepOrder: null,
      finishedAt: null,
    },
  });
  cancelFlags.delete(id);
  enqueueWork(tenantId, `workflow-execution:${id}`, () => runExecution(id, { retry: true }));
  return getExecution(tenantId, id);
}

export async function cancelExecution(tenantId: string, id: string): Promise<PublicExecution> {
  const exec = await prisma.workflowExecution.findFirst({ where: { id, tenantId } });
  if (!exec) throw notFound();

  if (
    exec.status !== WorkflowExecutionStatus.PENDING &&
    exec.status !== WorkflowExecutionStatus.RUNNING
  ) {
    throw new HttpError(409, "INVALID_STATE", `Execution is already ${exec.status}.`);
  }

  cancelFlags.add(id);

  if (exec.status === WorkflowExecutionStatus.PENDING) {
    await prisma.workflowExecution.update({
      where: { id },
      data: {
        status: WorkflowExecutionStatus.CANCELLED,
        errorMessage: "Cancelled before execution.",
        finishedAt: new Date(),
      },
    });
  } else {
    const activeRun = await prisma.run.findFirst({
      where: {
        workflowExecutionId: id,
        status: { in: [RunStatus.QUEUED, RunStatus.RUNNING] },
      },
    });
    if (activeRun) await requestCancel(activeRun.id);
  }

  return getExecution(tenantId, id);
}
