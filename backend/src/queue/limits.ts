import { prisma } from "../prisma";
import { config } from "../config";
import { entitlementsFor } from "../billing/plans";

/**
 * Per-tenant runtime limits (B4) — resolved from the tenant's plan and passed
 * down to the runtime container (maxRounds/commandTimeoutMs go into the task
 * payload read by run-task) and to the delegation guardrails
 * (maxDelegationDepth/maxChildRuns).
 *
 * Mirrors `concurrencyLimitFor`: with quota enforcement OFF (local dev), the
 * historical platform-wide defaults apply so nothing tightens unexpectedly.
 */

export interface RuntimeLimits {
  maxRounds: number;
  commandTimeoutMs: number;
  maxDelegationDepth: number;
  maxChildRuns: number;
}

/** Historical hardcoded values (pre-B4) — used when enforcement is off. */
const DEFAULT_LIMITS: RuntimeLimits = {
  maxRounds: 100,
  commandTimeoutMs: 120_000,
  maxDelegationDepth: config.MAX_DELEGATION_DEPTH,
  maxChildRuns: config.MAX_CHILD_RUNS_PER_RUN,
};

/**
 * Task-scoped budget (flagship-hardening): a caller (e.g. a scheduled digest
 * flow) can request a TIGHTER round budget than its plan so an agent can't loop
 * to the plan cap and burn time/cost. The override only ever tightens — it's
 * clamped to [1, planMax], and ignored when absent.
 */
export function clampMaxRounds(planMax: number, override: number | null | undefined): number {
  if (override === null || override === undefined || !Number.isFinite(override)) return planMax;
  return Math.max(1, Math.min(planMax, Math.floor(override)));
}

export async function runtimeLimitsFor(tenantId: string): Promise<RuntimeLimits> {
  if (!config.BILLING_ENFORCE_QUOTAS) return DEFAULT_LIMITS;
  const sub = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { plan: true },
  });
  const ent = entitlementsFor(sub?.plan ?? "FREE");
  return {
    maxRounds: ent.maxRounds,
    commandTimeoutMs: ent.commandTimeoutMs,
    maxDelegationDepth: ent.maxDelegationDepth,
    maxChildRuns: ent.maxChildRuns,
  };
}
