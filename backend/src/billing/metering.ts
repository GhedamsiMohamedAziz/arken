import { MeterKind, Prisma, Role, WorkspaceStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { HttpError } from "../middleware/error";
import { entitlementsFor, isUnlimited, type Entitlements } from "./plans";

/**
 * Loud spend-cap alert (flagship hardening): when the cap is hit, runs start
 * failing with 402 — tell the tenant's admins/owners ONCE per period so they
 * can raise the cap, instead of watching agents silently fail. Best-effort +
 * de-duped; never blocks the 402.
 */
async function notifySpendCapReached(tenantId: string, cap: number, periodStart: Date): Promise<void> {
  const title = "Spend cap reached";
  const already = await prisma.notification.findFirst({
    where: { tenantId, title, createdAt: { gte: periodStart } },
    select: { id: true },
  });
  if (already) return;
  const admins = await prisma.user.findMany({
    where: { tenantId, role: { in: [Role.ADMIN, Role.OWNER] } },
    select: { id: true },
  });
  if (admins.length === 0) return;
  await prisma.notification
    .createMany({
      data: admins.map((a) => ({
        userId: a.id,
        tenantId,
        title,
        body: `Your monthly LLM spend hit the $${cap} cap. New agent runs are blocked until you raise the cap or upgrade.`,
      })),
    })
    .catch(() => undefined);
}

/**
 * Phase 2 metering + enforcement.
 *
 * METERING is always on and purely additive — it writes to the append-only
 * `UsageRecord` ledger at the choke points (gateway, runner, run creation) and
 * never changes behaviour. ENFORCEMENT (quota gates + plan-based concurrency)
 * is gated behind `BILLING_ENFORCE_QUOTAS` (default true; set it to false in
 * backend/.env to keep a dev environment non-blocking).
 */

function startOfMonthUTC(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Append a usage record. Idempotent via the unique `idempotencyKey` — safe to
 * call from hot paths and to retry; a duplicate key is a silent no-op. Never
 * throws for a duplicate, and metering failures never break the metered action.
 */
export async function recordUsage(input: {
  tenantId: string;
  meter: MeterKind;
  quantity: number;
  costUsd?: number;
  idempotencyKey: string;
  periodStart?: Date;
}): Promise<void> {
  try {
    await prisma.usageRecord.create({
      data: {
        tenantId: input.tenantId,
        meter: input.meter,
        quantity: new Prisma.Decimal(input.quantity),
        costUsd: new Prisma.Decimal(input.costUsd ?? 0),
        idempotencyKey: input.idempotencyKey,
        periodStart: input.periodStart ?? startOfMonthUTC(),
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
    // Metering must never break the action it measures — log and move on.
    logger.warn({ err, meter: input.meter, tenantId: input.tenantId }, "usage record failed");
  }
}

/**
 * The per-tenant concurrency limit. When enforcement is off, the global default
 * (`TENANT_MAX_RUNS`) is used so behaviour is unchanged. Enterprise (unlimited)
 * is capped at the global queue size — there is no point admitting more than the
 * node can run at once.
 */
export async function concurrencyLimitFor(tenantId: string): Promise<number> {
  if (!config.BILLING_ENFORCE_QUOTAS) return config.TENANT_MAX_RUNS;
  const sub = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { plan: true },
  });
  const ent = entitlementsFor(sub?.plan ?? "FREE");
  return isUnlimited(ent.maxConcurrentRuns) ? config.GLOBAL_MAX_RUNS : ent.maxConcurrentRuns;
}

/**
 * Pre-run quota gate. No-op unless `BILLING_ENFORCE_QUOTAS` is on. Throws a 402
 * when the tenant is past-due, over its monthly run limit, or over its spend cap
 * — checked BEFORE the run is created so nothing starts that cannot be billed.
 */
export async function assertRunAllowed(tenantId: string): Promise<void> {
  if (!config.BILLING_ENFORCE_QUOTAS) return;

  const sub = await prisma.subscription.findUnique({ where: { tenantId } });
  const plan = sub?.plan ?? "FREE";
  const ent = entitlementsFor(plan);

  if (sub?.status === "PAST_DUE") {
    throw new HttpError(
      402,
      "SUBSCRIPTION_PAST_DUE",
      "Your subscription payment is past due. Update billing to resume runs."
    );
  }

  const periodStart = sub?.currentPeriodStart ?? startOfMonthUTC();

  if (!isUnlimited(ent.monthlyRunLimit)) {
    const runs = await prisma.run.count({
      where: { tenantId, createdAt: { gte: periodStart } },
    });
    if (runs >= ent.monthlyRunLimit) {
      throw new HttpError(
        402,
        "RUN_QUOTA_EXCEEDED",
        `Monthly run limit reached (${ent.monthlyRunLimit}). Upgrade your plan to run more.`
      );
    }
  }

  const cap = sub?.spendCapUsd != null ? Number(sub.spendCapUsd) : ent.monthlySpendCapUsd;
  if (!isUnlimited(cap)) {
    const agg = await prisma.costLog.aggregate({
      where: { tenantId, createdAt: { gte: periodStart } },
      _sum: { costUsd: true },
    });
    if (Number(agg._sum.costUsd ?? 0) >= cap) {
      throw new HttpError(
        402,
        "SPEND_CAP_REACHED",
        `Monthly spend cap reached ($${cap}). Raise the cap or upgrade to continue.`
      );
    }
  }
}

/**
 * Workspace-count gate. No-op unless `BILLING_ENFORCE_QUOTAS` is on. Throws a
 * 402 when creating one more workspace would exceed the plan's `maxWorkspaces`.
 */
export async function assertWorkspaceCreationAllowed(tenantId: string): Promise<void> {
  if (!config.BILLING_ENFORCE_QUOTAS) return;

  const sub = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { plan: true },
  });
  const ent = entitlementsFor(sub?.plan ?? "FREE");
  if (isUnlimited(ent.maxWorkspaces)) return;

  const count = await prisma.workspace.count({
    where: { tenantId, status: { not: WorkspaceStatus.DELETED } },
  });
  if (count >= ent.maxWorkspaces) {
    throw new HttpError(
      402,
      "QUOTA_EXCEEDED",
      `Workspace limit reached (${ent.maxWorkspaces}). Upgrade your plan to create more workspaces.`
    );
  }
}

/**
 * Generic plan-feature gate. No-op unless `BILLING_ENFORCE_QUOTAS` is on. Throws
 * a 402 when the tenant's plan does not include the named feature entitlement.
 * The single source of truth for "is this paid feature usable on this plan" —
 * routes/services call this instead of trusting role checks alone (a role gate
 * says WHO may act, not whether the plan includes the capability at all).
 */
type PlanFeature = keyof Entitlements["features"];

const FEATURE_UPSELL: Record<PlanFeature, string> = {
  remoteMcp: "Remote MCP servers are not included in your plan. Upgrade to Pro or higher.",
  rbac: "Role-based access control is not included in your plan. Upgrade to Team or higher.",
  audit: "The audit log is not included in your plan. Upgrade to Team or higher.",
  sso: "Single sign-on is an Enterprise feature. Contact us to upgrade.",
  vpc: "VPC deployment is an Enterprise feature. Contact us to upgrade.",
};

export async function assertFeatureEntitled(tenantId: string, feature: PlanFeature): Promise<void> {
  if (!config.BILLING_ENFORCE_QUOTAS) return;

  const sub = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { plan: true },
  });
  const ent = entitlementsFor(sub?.plan ?? "FREE");
  if (!ent.features[feature]) {
    throw new HttpError(402, "FEATURE_NOT_IN_PLAN", FEATURE_UPSELL[feature]);
  }
}

/**
 * Remote-MCP feature gate. No-op unless `BILLING_ENFORCE_QUOTAS` is on. Throws
 * a 402 when the tenant's plan does not include the `remoteMcp` entitlement.
 */
export async function assertRemoteMcpAllowed(tenantId: string): Promise<void> {
  return assertFeatureEntitled(tenantId, "remoteMcp");
}

/**
 * Gateway spend-cap gate — checked before EVERY provider call so a run in
 * flight cannot blow past the cap. One aggregate query on the month's CostLog
 * (the same source of truth as the billing page); no cache. No-op unless
 * `BILLING_ENFORCE_QUOTAS` is on.
 */
export async function assertSpendCapNotExceeded(tenantId: string): Promise<void> {
  if (!config.BILLING_ENFORCE_QUOTAS) return;

  const sub = await prisma.subscription.findUnique({ where: { tenantId } });
  const ent = entitlementsFor(sub?.plan ?? "FREE");
  const cap = sub?.spendCapUsd != null ? Number(sub.spendCapUsd) : ent.monthlySpendCapUsd;
  if (isUnlimited(cap)) return;

  const periodStart = sub?.currentPeriodStart ?? startOfMonthUTC();
  const agg = await prisma.costLog.aggregate({
    where: { tenantId, createdAt: { gte: periodStart } },
    _sum: { costUsd: true },
  });
  if (Number(agg._sum.costUsd ?? 0) >= cap) {
    // Alert the tenant's admins (once per period), then block the call.
    void notifySpendCapReached(tenantId, cap, periodStart);
    throw new HttpError(
      402,
      "SPEND_CAP_EXCEEDED",
      `Monthly spend cap reached ($${cap}). Raise the cap or upgrade to continue.`
    );
  }
}
