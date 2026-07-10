import { ModelPricing, Prisma, TriggerRunStatus, TriggerType } from "@prisma/client";
import { prisma } from "../prisma";
import { HttpError, notFound } from "../middleware/error";
import { invalidatePricingCache } from "../llm/pricing";
import { getRunTrace, TraceNode } from "../trace/trace.service";

/**
 * Platform-admin observability over TriggerRun. These queries are
 * INTENTIONALLY cross-tenant: this is the operator view (the route guard
 * requires a platform admin). All data comes from our database — the
 * Trigger.dev API is never queried.
 */

export interface AdminTriggerRunRow {
  runId: string; // TriggerRun id
  extRunId: string | null; // Trigger.dev run id
  status: TriggerRunStatus;
  triggerType: TriggerType;
  source: string;
  tenantId: string;
  tenantName: string;
  workspaceId: string;
  workspaceName: string | null;
  agentId: string | null;
  agentName: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  retryCount: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  platformRunIds: string[];
  workflowExecutionIds: string[];
  errorMessage: string | null;
  createdAt: string;
}

export interface AdminListFilters {
  status?: TriggerRunStatus;
  tenantId?: string;
  workspaceId?: string;
  triggerType?: TriggerType;
  from?: Date;
  to?: Date;
  cursor?: string;
  limit: number;
}

type TriggerRunWithLinks = Prisma.TriggerRunGetPayload<{
  include: {
    runs: {
      select: {
        id: true;
        costUsd: true;
        inputTokens: true;
        outputTokens: true;
        agentId: true;
        agent: { select: { name: true } };
      };
    };
    executions: {
      select: {
        id: true;
        totalCostUsd: true;
        totalInputTokens: true;
        totalOutputTokens: true;
        workflow: { select: { name: true } };
      };
    };
  };
}>;

function toRow(
  row: TriggerRunWithLinks,
  tenantNames: Map<string, string>,
  workspaceNames: Map<string, string>
): AdminTriggerRunRow {
  const costUsd =
    row.runs.reduce((acc, r) => acc + Number(r.costUsd), 0) +
    row.executions.reduce((acc, e) => acc + Number(e.totalCostUsd), 0);
  const inputTokens =
    row.runs.reduce((acc, r) => acc + r.inputTokens, 0) +
    row.executions.reduce((acc, e) => acc + e.totalInputTokens, 0);
  const outputTokens =
    row.runs.reduce((acc, r) => acc + r.outputTokens, 0) +
    row.executions.reduce((acc, e) => acc + e.totalOutputTokens, 0);
  const agent = row.runs[0]?.agent ?? null;
  const workflowName = row.executions[0]?.workflow?.name ?? null;
  return {
    runId: row.id,
    extRunId: row.extRunId,
    status: row.status,
    triggerType: row.triggerType,
    source: row.source,
    tenantId: row.tenantId,
    tenantName: tenantNames.get(row.tenantId) ?? row.tenantId,
    workspaceId: row.workspaceId,
    workspaceName: workspaceNames.get(row.workspaceId) ?? null,
    agentId: row.agentId ?? row.runs[0]?.agentId ?? null,
    agentName: agent?.name ?? (workflowName ? `workflow: ${workflowName}` : null),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    durationMs:
      row.startedAt && row.finishedAt
        ? row.finishedAt.getTime() - row.startedAt.getTime()
        : null,
    retryCount: row.retryCount,
    costUsd: Math.round(costUsd * 1e6) / 1e6,
    inputTokens,
    outputTokens,
    platformRunIds: row.runs.map((r) => r.id),
    workflowExecutionIds: row.executions.map((e) => e.id),
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

const RUN_LINK_SELECT = {
  runs: {
    select: {
      id: true,
      costUsd: true,
      inputTokens: true,
      outputTokens: true,
      agentId: true,
      agent: { select: { name: true } },
    },
  },
  executions: {
    select: {
      id: true,
      totalCostUsd: true,
      totalInputTokens: true,
      totalOutputTokens: true,
      workflow: { select: { name: true } },
    },
  },
} as const;

async function nameMaps(rows: Array<{ tenantId: string; workspaceId: string }>): Promise<{
  tenants: Map<string, string>;
  workspaces: Map<string, string>;
}> {
  const tenantIds = [...new Set(rows.map((r) => r.tenantId))];
  const workspaceIds = [...new Set(rows.map((r) => r.workspaceId))];
  const [tenants, workspaces] = await Promise.all([
    prisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true } }),
    prisma.workspace.findMany({
      where: { id: { in: workspaceIds } },
      select: { id: true, name: true },
    }),
  ]);
  return {
    tenants: new Map(tenants.map((t) => [t.id, t.name])),
    workspaces: new Map(workspaces.map((w) => [w.id, w.name])),
  };
}

export async function listTriggerRuns(filters: AdminListFilters): Promise<{
  runs: AdminTriggerRunRow[];
  nextCursor: string | null;
}> {
  const rows = await prisma.triggerRun.findMany({
    where: {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.tenantId ? { tenantId: filters.tenantId } : {}),
      ...(filters.workspaceId ? { workspaceId: filters.workspaceId } : {}),
      ...(filters.triggerType ? { triggerType: filters.triggerType } : {}),
      ...(filters.from || filters.to
        ? {
            createdAt: {
              ...(filters.from ? { gte: filters.from } : {}),
              ...(filters.to ? { lte: filters.to } : {}),
            },
          }
        : {}),
    },
    include: RUN_LINK_SELECT,
    orderBy: { createdAt: "desc" },
    take: filters.limit + 1,
    ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > filters.limit;
  const page = hasMore ? rows.slice(0, filters.limit) : rows;
  const { tenants, workspaces } = await nameMaps(page);

  return {
    runs: page.map((row) => toRow(row, tenants, workspaces)),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  };
}

/* ---------- Tenant / workspace lookup (searchable admin filters) ---------- */

export interface AdminLookupResult {
  id: string;
  label: string;
}

/**
 * Case-insensitive name search for the admin trigger-run filters, so operators
 * pick a tenant/workspace by name instead of pasting a raw id. Cross-tenant by
 * design (the route guard requires a platform admin). Capped so a bare query
 * can't return the whole table.
 */
export async function lookupTenants(
  q: string,
  limit = 20
): Promise<AdminLookupResult[]> {
  const term = q.trim();
  const rows = await prisma.tenant.findMany({
    where: term ? { name: { contains: term, mode: "insensitive" } } : {},
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: limit,
  });
  return rows.map((t) => ({ id: t.id, label: t.name }));
}

export async function lookupWorkspaces(
  q: string,
  limit = 20
): Promise<AdminLookupResult[]> {
  const term = q.trim();
  const rows = await prisma.workspace.findMany({
    where: term ? { name: { contains: term, mode: "insensitive" } } : {},
    select: { id: true, name: true, tenant: { select: { name: true } } },
    orderBy: { name: "asc" },
    take: limit,
  });
  return rows.map((w) => ({ id: w.id, label: `${w.name} · ${w.tenant.name}` }));
}

/* ---------- Model catalog (ModelPricing) — platform-admin CRUD ---------- */

export interface AdminModelPricingRow {
  id: string;
  model: string;
  provider: string;
  inputPerMTokUsd: number;
  outputPerMTokUsd: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

function toModelRow(row: ModelPricing): AdminModelPricingRow {
  return {
    id: row.id,
    model: row.model,
    provider: row.provider,
    inputPerMTokUsd: Number(row.inputPerMTokUsd),
    outputPerMTokUsd: Number(row.outputPerMTokUsd),
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listModelPricing(): Promise<AdminModelPricingRow[]> {
  const rows = await prisma.modelPricing.findMany({ orderBy: { model: "asc" } });
  return rows.map(toModelRow);
}

export async function createModelPricing(input: {
  model: string;
  provider: string;
  inputPerMTokUsd: number;
  outputPerMTokUsd: number;
  enabled: boolean;
}): Promise<AdminModelPricingRow> {
  try {
    const row = await prisma.modelPricing.create({ data: input });
    invalidatePricingCache();
    return toModelRow(row);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "CONFLICT", `Model "${input.model}" already exists.`);
    }
    throw err;
  }
}

export async function updateModelPricing(
  id: string,
  fields: {
    provider?: string;
    inputPerMTokUsd?: number;
    outputPerMTokUsd?: number;
    enabled?: boolean;
  }
): Promise<AdminModelPricingRow> {
  const existing = await prisma.modelPricing.findUnique({ where: { id } });
  if (!existing) throw notFound();
  const row = await prisma.modelPricing.update({
    where: { id },
    data: {
      ...(fields.provider !== undefined ? { provider: fields.provider } : {}),
      ...(fields.inputPerMTokUsd !== undefined
        ? { inputPerMTokUsd: fields.inputPerMTokUsd }
        : {}),
      ...(fields.outputPerMTokUsd !== undefined
        ? { outputPerMTokUsd: fields.outputPerMTokUsd }
        : {}),
      ...(fields.enabled !== undefined ? { enabled: fields.enabled } : {}),
    },
  });
  invalidatePricingCache();
  return toModelRow(row);
}

export interface AdminTriggerRunDetail {
  run: AdminTriggerRunRow;
  payloadSummary: unknown;
  hook: { id: string; name: string; source: TriggerType } | null;
  schedule: { id: string; name: string; cron: string } | null;
  /** Full OpenCode execution traces (events, MCP TOOL_CALLs, children, costs). */
  traces: TraceNode[];
  timeline: Array<{ at: string; label: string }>;
}

export async function getTriggerRunDetail(id: string): Promise<AdminTriggerRunDetail> {
  const row = await prisma.triggerRun.findUnique({
    where: { id },
    include: {
      ...RUN_LINK_SELECT,
      hook: { select: { id: true, name: true, source: true } },
      schedule: { select: { id: true, name: true, cron: true } },
    },
  });
  if (!row) throw notFound();

  const { tenants, workspaces } = await nameMaps([row]);

  // Full per-run traces (admin context: tenant scoping via the row itself).
  const traces: TraceNode[] = [];
  for (const run of row.runs) {
    traces.push(await getRunTrace(row.tenantId, run.id, 500));
  }

  const timeline: Array<{ at: string; label: string }> = [
    { at: row.createdAt.toISOString(), label: `Trigger received (${row.triggerType} · ${row.source})` },
  ];
  if (row.startedAt) timeline.push({ at: row.startedAt.toISOString(), label: "Dispatched to orchestrator" });
  for (const trace of traces) {
    if (trace.run.startedAt) {
      timeline.push({ at: trace.run.startedAt, label: `Run ${trace.run.id.slice(0, 8)}… started (${trace.run.agentName})` });
    }
    if (trace.run.finishedAt) {
      timeline.push({ at: trace.run.finishedAt, label: `Run ${trace.run.id.slice(0, 8)}… ${trace.run.status}` });
    }
  }
  if (row.finishedAt) timeline.push({ at: row.finishedAt.toISOString(), label: `Trigger ${row.status}` });
  timeline.sort((a, b) => a.at.localeCompare(b.at));

  return {
    run: toRow(row, tenants, workspaces),
    payloadSummary: row.payloadSummary,
    hook: row.hook,
    schedule: row.schedule,
    traces,
    timeline,
  };
}
