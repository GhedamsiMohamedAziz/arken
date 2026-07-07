import { AgentType, RunEventType, RunKind, RunStatus } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { HttpError } from "../middleware/error";
import { assertRunAllowed } from "../billing/metering";
import { emit } from "../events/event.service";
import { ensureAgentForType } from "../workflows/workflow.service";
import { RunTokenContext } from "../llm/tokens";
import { runtimeLimitsFor } from "./limits";
import { executeRunNow, remainingBudgetMs } from "./runner";

export interface DelegationResult {
  childRunId: string;
  status: RunStatus;
  output: string | null;
  error: string | null;
}

/**
 * delegate_to_agent [P1] — the ONE dynamic agent-to-agent tool (§4).
 * Executes a child run in the SAME container, bounded by server-side
 * guardrails; the child's cost rolls up into the parent's totals.
 */
export async function executeDelegation(
  ctx: RunTokenContext,
  input: { agentType: string; task: string }
): Promise<DelegationResult> {
  const parent = await prisma.run.findFirst({
    where: { id: ctx.runId, tenantId: ctx.tenantId },
    include: { agent: { select: { id: true } } },
  });
  if (!parent || parent.status !== RunStatus.RUNNING) {
    throw new HttpError(409, "INVALID_STATE", "Parent run is not running.");
  }

  // Guardrails — enforced server-side, never trusted from the runtime.
  // Plan-based (B4) when quota enforcement is on; platform defaults otherwise.
  const limits = await runtimeLimitsFor(ctx.tenantId);
  if (parent.depth >= limits.maxDelegationDepth) {
    throw new HttpError(
      422,
      "DELEGATION_LIMIT",
      `Maximum delegation depth (${limits.maxDelegationDepth}) reached.`
    );
  }
  const childCount = await prisma.run.count({ where: { parentRunId: parent.id } });
  if (childCount >= limits.maxChildRuns) {
    throw new HttpError(
      422,
      "DELEGATION_LIMIT",
      `Maximum child runs per run (${limits.maxChildRuns}) reached.`
    );
  }

  const agentType = input.agentType.toUpperCase() as AgentType;
  if (!Object.values(AgentType).includes(agentType) || agentType === AgentType.CUSTOM) {
    throw new HttpError(422, "VALIDATION_ERROR", `Invalid delegation agentType "${input.agentType}".`);
  }

  const budget = remainingBudgetMs(parent.id);
  const childTimeout = Math.max(10_000, (budget ?? 60_000) - 5_000);

  // Quota gate (Phase 2): a delegated child is a Run too — check BEFORE it is
  // created. No-op unless BILLING_ENFORCE_QUOTAS is on.
  await assertRunAllowed(ctx.tenantId);

  const agent = await ensureAgentForType(ctx.tenantId, ctx.workspaceId, agentType);
  const child = await prisma.run.create({
    data: {
      tenantId: ctx.tenantId,
      workspaceId: ctx.workspaceId,
      agentId: agent.id,
      status: RunStatus.QUEUED,
      input: input.task,
      kind: RunKind.DELEGATED,
      parentRunId: parent.id,
      depth: parent.depth + 1,
    },
  });

  await emit({
    tenantId: ctx.tenantId,
    workspaceId: ctx.workspaceId,
    runId: parent.id,
    type: RunEventType.AGENT_SWITCH,
    payload: {
      fromAgentId: parent.agentId,
      toAgentId: agent.id,
      childRunId: child.id,
      depth: child.depth,
    },
  });

  logger.info(
    { tenantId: ctx.tenantId, parentRunId: parent.id, childRunId: child.id, agentType },
    "delegation started"
  );

  // Child executes on the parent's budget — no extra queue slot.
  await executeRunNow(child.id, childTimeout);

  const finished = await prisma.run.findUnique({ where: { id: child.id } });
  if (!finished) throw new HttpError(500, "INTERNAL", "Child run disappeared.");

  // Roll child tokens/cost up into the parent (§4).
  await prisma.run.update({
    where: { id: parent.id },
    data: {
      inputTokens: { increment: finished.inputTokens },
      outputTokens: { increment: finished.outputTokens },
      costUsd: { increment: new Prisma.Decimal(finished.costUsd) },
    },
  });

  return {
    childRunId: finished.id,
    status: finished.status,
    output: finished.output,
    error: finished.errorMessage,
  };
}
