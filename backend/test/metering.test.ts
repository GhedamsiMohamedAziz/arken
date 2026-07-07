/**
 * Integration test for the usage meter ledger (Phase 2). Verifies the
 * idempotency-key guarantee against the real DB. Requires Postgres running and
 * at least one seeded tenant. Run: npm run test:metering
 *
 * All rows it writes are namespaced `test:metering:*` and deleted at the end.
 */
import assert from "node:assert/strict";
import { MeterKind } from "@prisma/client";
import { prisma } from "../src/prisma";
import { recordUsage } from "../src/billing/metering";

async function main(): Promise<void> {
  const tenant = await prisma.tenant.findFirst({ select: { id: true } });
  if (!tenant) {
    console.error("❌ no tenant in DB — run `npm run db:seed` first");
    process.exit(1);
  }
  const prefix = `test:metering:${tenant.id}`;
  const cleanup = () =>
    prisma.usageRecord.deleteMany({ where: { idempotencyKey: { startsWith: prefix } } });

  await cleanup(); // start clean

  const key = `${prefix}:fixed`;
  await recordUsage({ tenantId: tenant.id, meter: MeterKind.RUNS, quantity: 1, idempotencyKey: key });
  await recordUsage({ tenantId: tenant.id, meter: MeterKind.RUNS, quantity: 1, idempotencyKey: key }); // duplicate
  const dupCount = await prisma.usageRecord.count({ where: { idempotencyKey: key } });
  assert.equal(dupCount, 1, "a duplicate idempotencyKey must not create a second usage row");

  const key2 = `${prefix}:compute`;
  await recordUsage({
    tenantId: tenant.id,
    meter: MeterKind.COMPUTE_MINUTES,
    quantity: 2.5,
    costUsd: 0.01,
    idempotencyKey: key2,
  });
  const rec = await prisma.usageRecord.findUnique({ where: { idempotencyKey: key2 } });
  assert.ok(rec, "a distinct idempotencyKey creates a row");
  assert.equal(rec!.meter, "COMPUTE_MINUTES");
  assert.equal(Number(rec!.quantity), 2.5);

  await cleanup();
  await prisma.$disconnect();
  console.log("✅ metering ledger: idempotency + write verified (2 checks)");
}

main().catch(async (err) => {
  console.error("❌ metering test failed:", err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
