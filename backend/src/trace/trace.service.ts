import { Run, RunEvent, RunEventType } from "@prisma/client";
import { prisma } from "../prisma";
import { notFound } from "../middleware/error";

const MAX_DEPTH = 3;

export interface TraceCosts {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface ToolAggregate {
  server: string;
  tool: string;
  calls: number;
  failures: number;
  totalDurationMs: number;
}

export interface TraceNode {
  run: {
    id: string;
    kind: string;
    status: string;
    agentId: string;
    agentName: string;
    agentType: string;
    stepOrder: number | null;
    depth: number;
    startedAt: string | null;
    finishedAt: string | null;
    createdAt: string;
  };
  events: Array<{ seq: number; type: RunEventType; payload: unknown; createdAt: string }>;
  children: TraceNode[];
  costs: { self: TraceCosts; aggregated: TraceCosts };
  tools: ToolAggregate[];
}

type RunWithAgent = Run & { agent: { name: string; type: string } };

/**
 * Full execution trace (§6): descendant tree (depth ≤ 3) + ALL events for
 * those runs fetched in ONE query — no N+1.
 */
export async function getRunTrace(
  tenantId: string,
  runId: string,
  eventsLimit: number
): Promise<TraceNode> {
  const root = await prisma.run.findFirst({
    where: { id: runId, tenantId },
    include: { agent: { select: { name: true, type: true } } },
  });
  if (!root) throw notFound();

  // Collect descendants breadth-first, one query per level (≤ 3 levels).
  const allRuns: RunWithAgent[] = [root];
  let frontier = [root.id];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    const children = await prisma.run.findMany({
      where: { parentRunId: { in: frontier }, tenantId },
      include: { agent: { select: { name: true, type: true } } },
      orderBy: { createdAt: "asc" },
    });
    allRuns.push(...children);
    frontier = children.map((c) => c.id);
  }

  // One query for every event of every run in the tree.
  const events = await prisma.runEvent.findMany({
    where: { runId: { in: allRuns.map((r) => r.id) }, tenantId },
    orderBy: { seq: "asc" },
  });
  const eventsByRun = new Map<string, RunEvent[]>();
  for (const evt of events) {
    const list = eventsByRun.get(evt.runId) ?? [];
    list.push(evt);
    eventsByRun.set(evt.runId, list);
  }

  const childrenByParent = new Map<string, RunWithAgent[]>();
  for (const run of allRuns) {
    if (!run.parentRunId) continue;
    const list = childrenByParent.get(run.parentRunId) ?? [];
    list.push(run);
    childrenByParent.set(run.parentRunId, list);
  }

  return assembleNode(root, childrenByParent, eventsByRun, eventsLimit);
}

function assembleNode(
  run: RunWithAgent,
  childrenByParent: Map<string, RunWithAgent[]>,
  eventsByRun: Map<string, RunEvent[]>,
  eventsLimit: number
): TraceNode {
  const children = (childrenByParent.get(run.id) ?? []).map((child) =>
    assembleNode(child, childrenByParent, eventsByRun, eventsLimit)
  );

  const runEvents = (eventsByRun.get(run.id) ?? []).slice(0, eventsLimit);

  const self: TraceCosts = {
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    costUsd: Number(run.costUsd),
  };
  const aggregated: TraceCosts = children.reduce(
    (acc, child) => ({
      inputTokens: acc.inputTokens + child.costs.aggregated.inputTokens,
      outputTokens: acc.outputTokens + child.costs.aggregated.outputTokens,
      costUsd: acc.costUsd + child.costs.aggregated.costUsd,
    }),
    { ...self }
  );

  // Tool usage aggregation from TOOL_CALL events on this node.
  const toolMap = new Map<string, ToolAggregate>();
  for (const evt of eventsByRun.get(run.id) ?? []) {
    if (evt.type !== RunEventType.TOOL_CALL) continue;
    const payload = evt.payload as {
      server?: string;
      tool?: string;
      success?: boolean;
      durationMs?: number;
    };
    const key = `${payload.server}/${payload.tool}`;
    const entry = toolMap.get(key) ?? {
      server: payload.server ?? "unknown",
      tool: payload.tool ?? "unknown",
      calls: 0,
      failures: 0,
      totalDurationMs: 0,
    };
    entry.calls += 1;
    if (payload.success === false) entry.failures += 1;
    entry.totalDurationMs += payload.durationMs ?? 0;
    toolMap.set(key, entry);
  }

  return {
    run: {
      id: run.id,
      kind: run.kind,
      status: run.status,
      agentId: run.agentId,
      agentName: run.agent.name,
      agentType: run.agent.type,
      stepOrder: run.stepOrder,
      depth: run.depth,
      startedAt: run.startedAt?.toISOString() ?? null,
      finishedAt: run.finishedAt?.toISOString() ?? null,
      createdAt: run.createdAt.toISOString(),
    },
    events: runEvents.map((e) => ({
      seq: e.seq,
      type: e.type,
      payload: e.payload,
      createdAt: e.createdAt.toISOString(),
    })),
    children,
    costs: { self, aggregated },
    tools: [...toolMap.values()],
  };
}

/** Same aggregation across a workflow execution's step runs (§6). */
export async function getExecutionTrace(
  tenantId: string,
  executionId: string,
  eventsLimit: number
): Promise<{ executionId: string; steps: TraceNode[]; costs: TraceCosts }> {
  const exec = await prisma.workflowExecution.findFirst({
    where: { id: executionId, tenantId },
    select: { id: true },
  });
  if (!exec) throw notFound();

  const stepRuns = await prisma.run.findMany({
    where: { workflowExecutionId: executionId, tenantId },
    select: { id: true },
    orderBy: { stepOrder: "asc" },
  });

  const steps: TraceNode[] = [];
  for (const run of stepRuns) {
    steps.push(await getRunTrace(tenantId, run.id, eventsLimit));
  }

  const costs = steps.reduce(
    (acc, s) => ({
      inputTokens: acc.inputTokens + s.costs.aggregated.inputTokens,
      outputTokens: acc.outputTokens + s.costs.aggregated.outputTokens,
      costUsd: acc.costUsd + s.costs.aggregated.costUsd,
    }),
    { inputTokens: 0, outputTokens: 0, costUsd: 0 }
  );

  return { executionId, steps, costs };
}
