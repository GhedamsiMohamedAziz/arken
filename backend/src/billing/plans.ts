import { PlanTier } from "@prisma/client";
import { config } from "../config";

/**
 * Plan catalog + entitlements. Pure and side-effect free so it is trivially
 * unit-tested and safe to import anywhere. Stripe Price IDs come from env; the
 * limits here are the source of truth for enforcement (wired in Phase 2).
 *
 * A limit of `UNLIMITED` (-1) means "no cap" — callers must check with
 * `isUnlimited()` before comparing.
 */

export const UNLIMITED = -1;

export interface Entitlements {
  maxConcurrentRuns: number;
  monthlyRunLimit: number;
  monthlySpendCapUsd: number;
  maxWorkspaces: number;
  maxSeats: number;
  /** Max agent-loop rounds per run inside the runtime container (B4). */
  maxRounds: number;
  /** Per-command timeout (ms) for run_command inside the runtime container (B4). */
  commandTimeoutMs: number;
  /** Max delegation depth (delegate_to_agent nesting) per run (B4). */
  maxDelegationDepth: number;
  /** Max delegated child runs per parent run (B4). */
  maxChildRuns: number;
  features: {
    remoteMcp: boolean;
    rbac: boolean;
    audit: boolean;
    sso: boolean;
    vpc: boolean;
  };
}

export interface PlanDef {
  tier: PlanTier;
  name: string;
  /** Per-seat monthly price in USD. null = custom (Enterprise). 0 = Free. */
  monthlyPriceUsd: number | null;
  /** Can a customer self-serve Checkout onto this plan? */
  selfServe: boolean;
  entitlements: Entitlements;
}

export const PLANS: Record<PlanTier, PlanDef> = {
  FREE: {
    tier: "FREE",
    name: "Free",
    monthlyPriceUsd: 0,
    selfServe: false,
    entitlements: {
      maxConcurrentRuns: 1,
      monthlyRunLimit: 100,
      monthlySpendCapUsd: 5,
      maxWorkspaces: 1,
      maxSeats: 1,
      maxRounds: 100,
      commandTimeoutMs: 60_000,
      maxDelegationDepth: 1,
      maxChildRuns: 2,
      features: { remoteMcp: false, rbac: false, audit: false, sso: false, vpc: false },
    },
  },
  PRO: {
    tier: "PRO",
    name: "Pro",
    monthlyPriceUsd: 49,
    selfServe: true,
    entitlements: {
      maxConcurrentRuns: 3,
      monthlyRunLimit: 2_000,
      monthlySpendCapUsd: 200,
      maxWorkspaces: 5,
      maxSeats: 25,
      // Current platform defaults (MAX_ROUNDS=8, COMMAND_TIMEOUT_MS=120s,
      // MAX_DELEGATION_DEPTH=2, MAX_CHILD_RUNS_PER_RUN=5).
      maxRounds: 100,
      commandTimeoutMs: 120_000,
      maxDelegationDepth: 2,
      maxChildRuns: 5,
      features: { remoteMcp: true, rbac: false, audit: false, sso: false, vpc: false },
    },
  },
  TEAM: {
    tier: "TEAM",
    name: "Team",
    monthlyPriceUsd: 99,
    selfServe: true,
    entitlements: {
      maxConcurrentRuns: 10,
      monthlyRunLimit: 10_000,
      monthlySpendCapUsd: 2_000,
      maxWorkspaces: 25,
      maxSeats: 100,
      maxRounds: 100,
      commandTimeoutMs: 180_000,
      maxDelegationDepth: 3,
      maxChildRuns: 10,
      features: { remoteMcp: true, rbac: true, audit: true, sso: false, vpc: false },
    },
  },
  ENTERPRISE: {
    tier: "ENTERPRISE",
    name: "Enterprise",
    monthlyPriceUsd: null,
    selfServe: false,
    entitlements: {
      maxConcurrentRuns: UNLIMITED,
      monthlyRunLimit: UNLIMITED,
      monthlySpendCapUsd: UNLIMITED,
      maxWorkspaces: UNLIMITED,
      maxSeats: UNLIMITED,
      // Runtime knobs stay bounded even for Enterprise — they cap a single
      // run's blast radius, not the account's overall usage.
      maxRounds: 100,
      commandTimeoutMs: 300_000,
      maxDelegationDepth: 4,
      maxChildRuns: 20,
      features: { remoteMcp: true, rbac: true, audit: true, sso: true, vpc: true },
    },
  },
};

export function entitlementsFor(plan: PlanTier): Entitlements {
  return PLANS[plan].entitlements;
}

export function isUnlimited(limit: number): boolean {
  return limit < 0;
}

/**
 * Fraction of a limit consumed (0..1), or null when the limit is unlimited.
 * Clamped to [0, 1] so a UI meter never overflows.
 */
export function usageFraction(used: number, limit: number): number | null {
  if (isUnlimited(limit)) return null;
  if (limit <= 0) return used > 0 ? 1 : 0;
  return Math.min(1, Math.max(0, used / limit));
}

/** Stripe Price ID for a self-serve tier, or undefined if not configured. */
export function priceIdFor(plan: PlanTier): string | undefined {
  if (plan === "PRO") return config.STRIPE_PRICE_PRO;
  if (plan === "TEAM") return config.STRIPE_PRICE_TEAM;
  return undefined;
}

/** Reverse-map a Stripe Price ID to a PlanTier (webhook sync). */
export function planForPriceId(priceId: string | null | undefined): PlanTier | null {
  if (!priceId) return null;
  if (priceId === config.STRIPE_PRICE_PRO) return "PRO";
  if (priceId === config.STRIPE_PRICE_TEAM) return "TEAM";
  return null;
}
