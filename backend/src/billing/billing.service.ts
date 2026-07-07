import Stripe from "stripe";
import { PlanTier, Prisma, SubStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { HttpError } from "../middleware/error";
import {
  entitlementsFor,
  planForPriceId,
  priceIdFor,
  usageFraction,
  Entitlements,
  PLANS,
} from "./plans";

/* ---------- Stripe client (lazy — billing is optional) ---------- */

let stripeClient: Stripe | null = null;

function getStripe(): Stripe {
  if (!config.STRIPE_SECRET_KEY) {
    throw new HttpError(
      503,
      "BILLING_NOT_CONFIGURED",
      "Billing is not configured. Set STRIPE_SECRET_KEY (test mode), STRIPE_WEBHOOK_SECRET and STRIPE_PRICE_PRO / STRIPE_PRICE_TEAM in backend/.env."
    );
  }
  // SDK pins its own API version; do not override.
  if (!stripeClient) stripeClient = new Stripe(config.STRIPE_SECRET_KEY);
  return stripeClient;
}

function startOfMonthUTC(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/* ---------- Subscription provisioning ---------- */

/** Every tenant has exactly one Subscription row; default FREE/ACTIVE. Idempotent. */
export async function ensureSubscription(tenantId: string) {
  return prisma.subscription.upsert({
    where: { tenantId },
    create: { tenantId, plan: PlanTier.FREE, status: SubStatus.ACTIVE },
    update: {},
  });
}

/* ---------- Read model for the billing page ---------- */

export interface BillingState {
  configured: boolean;
  plan: PlanTier;
  planName: string;
  status: SubStatus;
  seats: number;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  entitlements: Entitlements;
  usage: {
    periodStart: string;
    spendUsd: number;
    runs: number;
    seats: number;
    limits: { monthlyRunLimit: number; monthlySpendCapUsd: number; maxSeats: number };
    // 0..1, or null when the limit is unlimited.
    fractions: { runs: number | null; spend: number | null; seats: number | null };
  };
  catalog: Array<{
    tier: PlanTier;
    name: string;
    monthlyPriceUsd: number | null;
    selfServe: boolean;
    current: boolean;
  }>;
}

export async function getBillingState(tenantId: string): Promise<BillingState> {
  const sub = await ensureSubscription(tenantId);
  const ent = entitlementsFor(sub.plan);
  const periodStart = sub.currentPeriodStart ?? startOfMonthUTC();

  const [spendAgg, runs, seats] = await Promise.all([
    prisma.costLog.aggregate({
      where: { tenantId, createdAt: { gte: periodStart } },
      _sum: { costUsd: true },
    }),
    prisma.run.count({ where: { tenantId, createdAt: { gte: periodStart } } }),
    prisma.user.count({ where: { tenantId } }),
  ]);

  const spendUsd = Number(spendAgg._sum.costUsd ?? 0);
  // A customer-set cap (if any) overrides the plan default.
  const spendCap = sub.spendCapUsd != null ? Number(sub.spendCapUsd) : ent.monthlySpendCapUsd;

  return {
    configured: config.billingEnabled,
    plan: sub.plan,
    planName: PLANS[sub.plan].name,
    status: sub.status,
    seats: sub.seats,
    currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    entitlements: ent,
    usage: {
      periodStart: periodStart.toISOString(),
      spendUsd,
      runs,
      seats,
      limits: {
        monthlyRunLimit: ent.monthlyRunLimit,
        monthlySpendCapUsd: spendCap,
        maxSeats: ent.maxSeats,
      },
      fractions: {
        runs: usageFraction(runs, ent.monthlyRunLimit),
        spend: usageFraction(spendUsd, spendCap),
        seats: usageFraction(seats, ent.maxSeats),
      },
    },
    catalog: Object.values(PLANS).map((p) => ({
      tier: p.tier,
      name: p.name,
      monthlyPriceUsd: p.monthlyPriceUsd,
      selfServe: p.selfServe,
      current: p.tier === sub.plan,
    })),
  };
}

/* ---------- Checkout + Billing Portal ---------- */

export async function createCheckoutSession(
  tenantId: string,
  userEmail: string,
  plan: PlanTier
): Promise<string> {
  const stripe = getStripe();
  const planDef = PLANS[plan];
  if (!planDef.selfServe) {
    throw new HttpError(
      400,
      "PLAN_NOT_SELF_SERVE",
      `The ${planDef.name} plan is not available for self-serve checkout.`
    );
  }
  const priceId = priceIdFor(plan);
  if (!priceId) {
    throw new HttpError(
      503,
      "PRICE_NOT_CONFIGURED",
      `No Stripe price configured for ${planDef.name}. Set STRIPE_PRICE_${plan} in backend/.env.`
    );
  }

  const sub = await ensureSubscription(tenantId);
  let customerId = sub.stripeCustomerId;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: userEmail,
      metadata: { tenantId },
    });
    customerId = customer.id;
    await prisma.subscription.update({
      where: { tenantId },
      data: { stripeCustomerId: customerId },
    });
  }

  const base = config.PUBLIC_BASE_URL.replace(/\/$/, "");
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    line_items: [{ price: priceId, quantity: Math.max(1, sub.seats) }],
    subscription_data: {
      trial_period_days: config.BILLING_TRIAL_DAYS,
      metadata: { tenantId },
    },
    allow_promotion_codes: true,
    success_url: `${base}/dashboard/costs?checkout=success`,
    cancel_url: `${base}/dashboard/costs?checkout=cancel`,
  });

  if (!session.url) {
    throw new HttpError(502, "CHECKOUT_FAILED", "Stripe did not return a checkout URL.");
  }
  return session.url;
}

export async function createPortalSession(tenantId: string): Promise<string> {
  const stripe = getStripe();
  const sub = await ensureSubscription(tenantId);
  if (!sub.stripeCustomerId) {
    throw new HttpError(
      400,
      "NO_BILLING_ACCOUNT",
      "No billing account yet — upgrade to a paid plan first."
    );
  }
  const base = config.PUBLIC_BASE_URL.replace(/\/$/, "");
  const session = await stripe.billingPortal.sessions.create({
    customer: sub.stripeCustomerId,
    return_url: `${base}/dashboard/costs`,
  });
  return session.url;
}

/* ---------- Webhook ---------- */

function mapStatus(s: Stripe.Subscription.Status): SubStatus {
  switch (s) {
    case "trialing":
      return SubStatus.TRIALING;
    case "active":
      return SubStatus.ACTIVE;
    case "canceled":
    case "incomplete_expired":
      return SubStatus.CANCELED;
    // past_due / unpaid / incomplete / paused → treat as PAST_DUE (block new work,
    // keep the record) until Stripe resolves it.
    default:
      return SubStatus.PAST_DUE;
  }
}

/** Sync a local Subscription row to the state of a Stripe subscription. Idempotent. */
export async function syncFromStripeSubscription(s: Stripe.Subscription): Promise<void> {
  const customerId = typeof s.customer === "string" ? s.customer : s.customer.id;
  const item = s.items.data[0];
  const priceId = item?.price?.id ?? null;
  const plan = planForPriceId(priceId);
  // In the pinned API version the period lives on the subscription ITEM.
  const periodStart = item?.current_period_start ? new Date(item.current_period_start * 1000) : null;
  const periodEnd = item?.current_period_end ? new Date(item.current_period_end * 1000) : null;
  const seats = item?.quantity ?? 1;

  const tenantId =
    s.metadata?.tenantId ??
    (
      await prisma.subscription.findFirst({
        where: { stripeCustomerId: customerId },
        select: { tenantId: true },
      })
    )?.tenantId ??
    null;

  if (!tenantId) {
    logger.warn({ customerId, subId: s.id }, "stripe webhook: no tenant for subscription");
    return;
  }

  const status = mapStatus(s.status);
  const canceled = status === SubStatus.CANCELED;

  await prisma.subscription.update({
    where: { tenantId },
    data: {
      stripeCustomerId: customerId,
      stripeSubscriptionId: s.id,
      // On cancellation the record stays but entitlements drop to FREE.
      plan: canceled ? PlanTier.FREE : plan ?? undefined,
      status,
      seats,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: s.cancel_at_period_end,
    },
  });
  logger.info({ tenantId, plan: canceled ? "FREE" : plan, status }, "synced subscription from stripe");
}

/**
 * Pull the tenant's current subscription straight from Stripe and sync the local
 * row — a webhook-miss safety net (e.g. no `stripe listen` in local dev). Picks
 * the active/trialing subscription for the stored customer, else the most recent.
 * Returns the resulting plan/status, or null if there's nothing to sync.
 */
export async function resyncSubscription(
  tenantId: string
): Promise<{ plan: PlanTier; status: SubStatus } | null> {
  const stripe = getStripe();
  const local = await ensureSubscription(tenantId);
  if (!local.stripeCustomerId) return null;

  const list = await stripe.subscriptions.list({
    customer: local.stripeCustomerId,
    status: "all",
    limit: 5,
  });
  const chosen =
    list.data.find((s) => s.status === "active" || s.status === "trialing") ?? list.data[0];
  if (!chosen) return null;

  await syncFromStripeSubscription(chosen);
  const updated = await prisma.subscription.findUnique({ where: { tenantId } });
  return updated ? { plan: updated.plan, status: updated.status } : null;
}

/**
 * Verify + process a Stripe webhook. Idempotent: an already-seen event.id is a
 * no-op. Processing is itself idempotent (absolute-state sync), so we dedupe by
 * checking first and recording after success — a retry after a transient failure
 * safely re-runs instead of being swallowed.
 */
export async function handleStripeWebhook(
  rawBody: Buffer,
  signature: string | undefined
): Promise<{ received: true; duplicate: boolean }> {
  const stripe = getStripe();
  if (!config.STRIPE_WEBHOOK_SECRET) {
    throw new HttpError(503, "BILLING_NOT_CONFIGURED", "STRIPE_WEBHOOK_SECRET is not set.");
  }
  if (!signature) {
    throw new HttpError(400, "MISSING_SIGNATURE", "Missing Stripe-Signature header.");
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, config.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    throw new HttpError(
      400,
      "INVALID_SIGNATURE",
      `Webhook signature verification failed: ${err instanceof Error ? err.message : "unknown"}`
    );
  }

  const seen = await prisma.webhookEvent.findUnique({ where: { id: event.id } });
  if (seen) {
    logger.info({ eventId: event.id, type: event.type }, "duplicate stripe webhook ignored");
    return { received: true, duplicate: true };
  }

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      const subId =
        typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id;
      if (subId) {
        const s = await stripe.subscriptions.retrieve(subId);
        await syncFromStripeSubscription(s);
      }
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      await syncFromStripeSubscription(event.data.object as Stripe.Subscription);
      break;
    }
    default:
      break; // other event types are acknowledged and ignored
  }

  // Record AFTER success so a failed handler can be retried by Stripe.
  await prisma.webhookEvent
    .create({ data: { id: event.id, type: event.type } })
    .catch((err: unknown) => {
      // Concurrent duplicate delivery already recorded it — safe to ignore.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
        throw err;
      }
    });

  return { received: true, duplicate: false };
}
