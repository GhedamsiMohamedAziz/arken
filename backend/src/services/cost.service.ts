import { prisma } from "../prisma";

export type CostGroupBy = "workspace" | "agent" | "model";

export interface CostBreakdownRow {
  key: string;
  label: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  calls: number;
}

export interface CostSummary {
  from: string | null;
  to: string | null;
  totals: { inputTokens: number; outputTokens: number; costUsd: number; calls: number };
  breakdown: CostBreakdownRow[];
  groupBy: CostGroupBy;
}

export async function costSummary(
  tenantId: string,
  opts: { from?: Date; to?: Date; groupBy: CostGroupBy }
): Promise<CostSummary> {
  const where = {
    tenantId,
    ...(opts.from || opts.to
      ? {
          createdAt: {
            ...(opts.from ? { gte: opts.from } : {}),
            ...(opts.to ? { lte: opts.to } : {}),
          },
        }
      : {}),
  };

  const totalsAgg = await prisma.costLog.aggregate({
    where,
    _sum: { inputTokens: true, outputTokens: true, costUsd: true },
    _count: { _all: true },
  });

  const groupField =
    opts.groupBy === "workspace"
      ? ("workspaceId" as const)
      : opts.groupBy === "agent"
        ? ("agentId" as const)
        : ("model" as const);

  const grouped = await prisma.costLog.groupBy({
    by: [groupField],
    where,
    _sum: { inputTokens: true, outputTokens: true, costUsd: true },
    _count: { _all: true },
    orderBy: { _sum: { costUsd: "desc" } },
  });

  // Cap the breakdown at the top spenders and fold the long tail into a single
  // "Other" row. `grouped` is already ordered by spend desc, so slicing keeps
  // the highest-cost rows. The grand total (totalsAgg) is unaffected.
  const TOP_N = 50;
  const topGroups = grouped.slice(0, TOP_N);
  const restGroups = grouped.slice(TOP_N);

  // Resolve display labels for workspace / agent ids — only for the visible top rows.
  const labels = new Map<string, string>();
  if (opts.groupBy === "workspace") {
    const ids = topGroups.map((g) => g.workspaceId).filter(Boolean);
    const rows = await prisma.workspace.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true },
    });
    for (const row of rows) labels.set(row.id, row.name);
  } else if (opts.groupBy === "agent") {
    const ids = topGroups.map((g) => g.agentId).filter((v): v is string => v !== null);
    const rows = await prisma.agent.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true },
    });
    for (const row of rows) labels.set(row.id, row.name);
  }

  const breakdown: CostBreakdownRow[] = topGroups.map((g) => {
    const key = String(g[groupField] ?? "unknown");
    return {
      key,
      label: opts.groupBy === "model" ? key : (labels.get(key) ?? key),
      inputTokens: g._sum.inputTokens ?? 0,
      outputTokens: g._sum.outputTokens ?? 0,
      costUsd: Number(g._sum.costUsd ?? 0),
      calls: g._count._all,
    };
  });

  if (restGroups.length > 0) {
    const other = restGroups.reduce(
      (acc, g) => {
        acc.inputTokens += g._sum.inputTokens ?? 0;
        acc.outputTokens += g._sum.outputTokens ?? 0;
        acc.costUsd += Number(g._sum.costUsd ?? 0);
        acc.calls += g._count._all;
        return acc;
      },
      { inputTokens: 0, outputTokens: 0, costUsd: 0, calls: 0 }
    );
    breakdown.push({
      key: "__other__",
      label: `Other (${restGroups.length} more)`,
      inputTokens: other.inputTokens,
      outputTokens: other.outputTokens,
      costUsd: other.costUsd,
      calls: other.calls,
    });
  }

  return {
    from: opts.from?.toISOString() ?? null,
    to: opts.to?.toISOString() ?? null,
    totals: {
      inputTokens: totalsAgg._sum.inputTokens ?? 0,
      outputTokens: totalsAgg._sum.outputTokens ?? 0,
      costUsd: Number(totalsAgg._sum.costUsd ?? 0),
      calls: totalsAgg._count._all,
    },
    breakdown,
    groupBy: opts.groupBy,
  };
}
