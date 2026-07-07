/**
 * Unit tests for the billing plan catalog + entitlements. Pure logic — no DB,
 * no Stripe (config.ts is imported transitively but makes no connection).
 * Converted from the legacy tsx script test/plans.test.ts.
 */
import { describe, expect, it } from "vitest";
import { PLANS, entitlementsFor, isUnlimited, planForPriceId, usageFraction } from "./plans";

describe("billing/plans catalog", () => {
  it("exposes exactly the four tiers with correct self-serve + pricing", () => {
    expect(Object.keys(PLANS).sort()).toEqual(["ENTERPRISE", "FREE", "PRO", "TEAM"]);
    expect(PLANS.FREE.selfServe).toBe(false);
    expect(PLANS.PRO.selfServe).toBe(true);
    expect(PLANS.TEAM.selfServe).toBe(true);
    expect(PLANS.ENTERPRISE.selfServe).toBe(false);
    expect(PLANS.FREE.monthlyPriceUsd).toBe(0);
    expect(PLANS.PRO.monthlyPriceUsd).toBe(49);
    expect(PLANS.TEAM.monthlyPriceUsd).toBe(99);
    expect(PLANS.ENTERPRISE.monthlyPriceUsd).toBeNull();
  });

  it("every plan's tier matches its catalog key", () => {
    for (const [key, def] of Object.entries(PLANS)) expect(def.tier).toBe(key);
  });
});

describe("entitlementsFor", () => {
  it("FREE: minimal quotas, no paid features", () => {
    const e = entitlementsFor("FREE");
    expect(e.maxConcurrentRuns).toBe(1);
    expect(e.monthlyRunLimit).toBe(100);
    expect(e.maxWorkspaces).toBe(1);
    expect(e.maxSeats).toBe(1);
    expect(e.features).toEqual({ remoteMcp: false, rbac: false, audit: false, sso: false, vpc: false });
  });

  it("PRO unlocks remoteMcp but not rbac/audit", () => {
    const e = entitlementsFor("PRO");
    expect(e.features.remoteMcp).toBe(true);
    expect(e.features.rbac).toBe(false);
    expect(e.features.audit).toBe(false);
  });

  it("TEAM unlocks rbac + audit but not sso", () => {
    const e = entitlementsFor("TEAM");
    expect(e.features.rbac).toBe(true);
    expect(e.features.audit).toBe(true);
    expect(e.features.sso).toBe(false);
  });

  it("limits strictly increase FREE < PRO < TEAM", () => {
    expect(entitlementsFor("FREE").monthlyRunLimit).toBeLessThan(entitlementsFor("PRO").monthlyRunLimit);
    expect(entitlementsFor("PRO").monthlyRunLimit).toBeLessThan(entitlementsFor("TEAM").monthlyRunLimit);
    expect(entitlementsFor("FREE").maxConcurrentRuns).toBeLessThan(entitlementsFor("PRO").maxConcurrentRuns);
    expect(entitlementsFor("PRO").maxConcurrentRuns).toBeLessThan(entitlementsFor("TEAM").maxConcurrentRuns);
    expect(entitlementsFor("FREE").monthlySpendCapUsd).toBeLessThan(entitlementsFor("PRO").monthlySpendCapUsd);
    expect(entitlementsFor("PRO").monthlySpendCapUsd).toBeLessThan(entitlementsFor("TEAM").monthlySpendCapUsd);
  });

  it("ENTERPRISE: unlimited on every quota, all features on", () => {
    const e = entitlementsFor("ENTERPRISE");
    expect(isUnlimited(e.maxConcurrentRuns)).toBe(true);
    expect(isUnlimited(e.monthlyRunLimit)).toBe(true);
    expect(isUnlimited(e.monthlySpendCapUsd)).toBe(true);
    expect(isUnlimited(e.maxWorkspaces)).toBe(true);
    expect(isUnlimited(e.maxSeats)).toBe(true);
    expect(e.features).toEqual({ remoteMcp: true, rbac: true, audit: true, sso: true, vpc: true });
  });
});

describe("isUnlimited", () => {
  it("is true only for negative sentinels", () => {
    expect(isUnlimited(-1)).toBe(true);
    expect(isUnlimited(0)).toBe(false);
    expect(isUnlimited(100)).toBe(false);
  });
});

describe("usageFraction", () => {
  it("returns the consumed fraction", () => {
    expect(usageFraction(50, 100)).toBe(0.5);
    expect(usageFraction(0, 100)).toBe(0);
    expect(usageFraction(100, 100)).toBe(1);
  });

  it("clamps over-limit usage to 1", () => {
    expect(usageFraction(150, 100)).toBe(1);
  });

  it("clamps negative usage to 0", () => {
    expect(usageFraction(-5, 100)).toBe(0);
  });

  it("returns null for unlimited limits", () => {
    expect(usageFraction(5, -1)).toBeNull();
  });

  it("zero limit: 0 when unused, 1 for any usage", () => {
    expect(usageFraction(0, 0)).toBe(0);
    expect(usageFraction(5, 0)).toBe(1);
  });
});

describe("planForPriceId", () => {
  it("returns null for unknown / empty price IDs", () => {
    expect(planForPriceId(undefined)).toBeNull();
    expect(planForPriceId(null)).toBeNull();
    expect(planForPriceId("")).toBeNull();
    expect(planForPriceId("price_does_not_exist")).toBeNull();
  });
});
