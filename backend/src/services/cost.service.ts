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

  // Resolve display labels for workspace / agent ids.
  const labels = new Map<string, string>();
  if (opts.groupBy === "workspace") {
    const ids = grouped.map((g) => g.workspaceId).filter(Boolean);
    const rows = await prisma.workspace.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true },
    });
    for (const row of rows) labels.set(row.id, row.name);
  } else if (opts.groupBy === "agent") {
    const ids = grouped.map((g) => g.agentId).filter((v): v is string => v !== null);
    const rows = await prisma.agent.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true },
    });
    for (const row of rows) labels.set(row.id, row.name);
  }

  const breakdown: CostBreakdownRow[] = grouped.map((g) => {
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
