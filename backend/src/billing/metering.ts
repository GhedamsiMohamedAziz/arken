import { MeterKind, Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { HttpError } from "../middleware/error";
import { entitlementsFor, isUnlimited } from "./plans";

/**
 * Phase 2 metering + enforcement.
 *
 * METERING is always on and purely additive — it writes to the append-only
 * `UsageRecord` ledger at the choke points (gateway, runner, run creation) and
 * never changes behaviour. ENFORCEMENT (quota gates + plan-based concurrency)
 * is gated behind `BILLING_ENFORCE_QUOTAS` (default false) so turning on billing
 * caps is a deliberate switch, not a surprise that blocks dev runs.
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
