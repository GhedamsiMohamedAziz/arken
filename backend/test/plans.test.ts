/**
 * Unit tests for the billing plan catalog + entitlements (pure logic — no DB,
 * no Stripe). Run: npm run test:billing
 *
 * Importing plans.ts pulls in config.ts, which validates env from backend/.env
 * (DATABASE_URL etc.) but makes no DB connection, so this stays a pure unit test.
 */
import assert from "node:assert/strict";
import {
  PLANS,
  entitlementsFor,
  isUnlimited,
  planForPriceId,
  usageFraction,
} from "../src/billing/plans";

let passed = 0;
const failures: string[] = [];
function check(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

check("entitlementsFor FREE", () => {
  const e = entitlementsFor("FREE");
  assert.equal(e.maxConcurrentRuns, 1);
  assert.equal(e.monthlyRunLimit, 100);
  assert.equal(e.maxWorkspaces, 1);
  assert.equal(e.features.remoteMcp, false);
  assert.equal(e.features.rbac, false);
});

check("entitlementsFor TEAM unlocks rbac + audit", () => {
  const e = entitlementsFor("TEAM");
  assert.equal(e.features.rbac, true);
  assert.equal(e.features.audit, true);
  assert.equal(e.features.sso, false);
});

check("limits strictly increase FREE < PRO < TEAM", () => {
  assert.ok(entitlementsFor("FREE").monthlyRunLimit < entitlementsFor("PRO").monthlyRunLimit);
  assert.ok(entitlementsFor("PRO").monthlyRunLimit < entitlementsFor("TEAM").monthlyRunLimit);
  assert.ok(entitlementsFor("FREE").maxConcurrentRuns < entitlementsFor("PRO").maxConcurrentRuns);
  assert.ok(entitlementsFor("PRO").maxConcurrentRuns < entitlementsFor("TEAM").maxConcurrentRuns);
});

check("ENTERPRISE is unlimited on every quota + all features on", () => {
  const e = entitlementsFor("ENTERPRISE");
  assert.ok(isUnlimited(e.monthlyRunLimit));
  assert.ok(isUnlimited(e.monthlySpendCapUsd));
  assert.ok(isUnlimited(e.maxConcurrentRuns));
  assert.ok(isUnlimited(e.maxSeats));
  assert.equal(e.features.sso, true);
  assert.equal(e.features.vpc, true);
});

check("isUnlimited", () => {
  assert.equal(isUnlimited(-1), true);
  assert.equal(isUnlimited(0), false);
  assert.equal(isUnlimited(100), false);
});

check("usageFraction: normal, clamp, zero, unlimited, zero-limit", () => {
  assert.equal(usageFraction(50, 100), 0.5);
  assert.equal(usageFraction(150, 100), 1); // over-limit clamps to 1
  assert.equal(usageFraction(0, 100), 0);
  assert.equal(usageFraction(5, -1), null); // unlimited → null
  assert.equal(usageFraction(0, 0), 0);
  assert.equal(usageFraction(5, 0), 1); // any usage against a zero limit is full
});

check("planForPriceId returns null for unknown / empty", () => {
  assert.equal(planForPriceId(undefined), null);
  assert.equal(planForPriceId(null), null);
  assert.equal(planForPriceId("price_does_not_exist"), null);
});

check("catalog: all four tiers, correct self-serve + pricing", () => {
  assert.deepEqual(Object.keys(PLANS).sort(), ["ENTERPRISE", "FREE", "PRO", "TEAM"]);
  assert.equal(PLANS.FREE.selfServe, false);
  assert.equal(PLANS.PRO.selfServe, true);
  assert.equal(PLANS.TEAM.selfServe, true);
  assert.equal(PLANS.ENTERPRISE.selfServe, false);
  assert.equal(PLANS.FREE.monthlyPriceUsd, 0);
  assert.equal(PLANS.PRO.monthlyPriceUsd, 49);
  assert.equal(PLANS.ENTERPRISE.monthlyPriceUsd, null);
  // Every plan's `tier` matches its catalog key.
  for (const [key, def] of Object.entries(PLANS)) assert.equal(def.tier, key);
});

if (failures.length) {
  console.error(`\n❌ ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error("  - " + f);
  process.exit(1);
}
console.log(`\n✅ ${passed} billing plan checks passed`);
