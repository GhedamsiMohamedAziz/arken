import { MeterKind, RunKind, RunStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { HttpError } from "../middleware/error";
import { getAgent } from "../services/agent.service";
import { getWorkspace } from "../services/workspace.service";
import { enqueueRun } from "../queue/runner";
import { assertRunAllowed, recordUsage } from "../billing/metering";
import { createExecution } from "../workflows/execution.service";
import { getWorkflow } from "../workflows/workflow.service";
import { config } from "../config";
import { failTrigger, markTriggerRunning } from "./ingest.service";

/**
 * The backend orchestration entrypoint. Trigger.dev tasks (or the local
 * fallback) call this with a triggerRunId — everything tenant-, container-,
 * MCP- and cost-related happens HERE, never inside Trigger.dev.
 */
export async function dispatchTriggerRun(triggerRunId: string, attempt: number): Promise<{
  triggerRunId: string;
  runId?: string | null;
  executionId?: string | null;
  replayed: boolean;
}> {
  const triggerRun = await prisma.triggerRun.findUnique({
    where: { id: triggerRunId },
    include: { hook: true, schedule: true },
  });
  if (!triggerRun) {
    throw new HttpError(404, "NOT_FOUND", `Unknown triggerRunId ${triggerRunId}.`);
  }

  // Idempotent redelivery: if a platform run/execution already exists, return it.
  const existingRun = await prisma.run.findFirst({
    where: { triggerRunId },
    select: { id: true },
  });
  if (existingRun) {
    return { triggerRunId, runId: existingRun.id, replayed: true };
  }
  const existingExec = await prisma.workflowExecution.findFirst({
    where: { triggerRunId },
    select: { id: true },
  });
  if (existingExec) {
    return { triggerRunId, executionId: existingExec.id, replayed: true };
  }

  await markTriggerRunning(triggerRunId, attempt);

  try {
    // Multi-tenant resolution — tenantId comes from OUR row, never the caller.
    const workspace = await getWorkspace(triggerRun.tenantId, triggerRun.workspaceId);

    const input = renderTriggerInput(triggerRun.hook?.inputTemplate ?? triggerRun.schedule?.input ?? "{{payload}}", {
      payload: JSON.stringify(triggerRun.payloadSummary, null, 2),
      source: triggerRun.source,
    });

    // Workflow target: the trigger starts a full multi-agent execution.
    const workflowId = triggerRun.hook?.workflowId ?? triggerRun.schedule?.workflowId;
    if (workflowId) {
      await getWorkflow(triggerRun.tenantId, workflowId); // 404 if gone
      const { execution } = await createExecution(triggerRun.tenantId, workflowId, {
        input,
        triggerRunId,
      });
      logger.info(
        { triggerRunId, executionId: execution.id, tenantId: triggerRun.tenantId },
        "trigger dispatched to workflow engine"
      );
      return { triggerRunId, executionId: execution.id, replayed: false };
    }

    const agentId = triggerRun.agentId ?? triggerRun.hook?.agentId ?? triggerRun.schedule?.agentId;
    if (!agentId) throw new Error("Trigger has no agent or workflow to dispatch to.");
    const agent = await getAgent(triggerRun.tenantId, agentId);

    // Quota gate (Phase 2): a 402 here is caught below → the TriggerRun fails
    // cleanly with the reason, instead of silently exceeding the plan.
    await assertRunAllowed(triggerRun.tenantId);

    const run = await prisma.run.create({
      data: {
        tenantId: triggerRun.tenantId,
        workspaceId: workspace.id,
        agentId: agent.id,
        status: RunStatus.QUEUED,
        input,
        kind: RunKind.SINGLE,
        triggerRunId,
      },
    });

    // Enqueue before metering; on queue failure fail the run closed (the outer
    // catch fails the trigger) so we never leave a QUEUED run with no job.
    try {
      await enqueueRun(run.id, triggerRun.tenantId, config.RUN_DEFAULT_TIMEOUT_MS);
    } catch (err) {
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
      throw err;
    }

    await recordUsage({
      tenantId: triggerRun.tenantId,
      meter: MeterKind.RUNS,
      quantity: 1,
      idempotencyKey: `run:${run.id}`,
    });
    logger.info(
      { triggerRunId, runId: run.id, tenantId: triggerRun.tenantId, type: triggerRun.triggerType },
      "trigger dispatched to run pipeline"
    );
    return { triggerRunId, runId: run.id, replayed: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Dispatch failed.";
    await failTrigger(triggerRunId, message);
    throw err;
  }
}

/** Plain substitution only — same policy as workflow templates. */
function renderTriggerInput(
  template: string,
  vars: { payload: string; source: string }
): string {
  return template
    .split("{{payload}}")
    .join(vars.payload)
    .split("{{source}}")
    .join(vars.source);
}
