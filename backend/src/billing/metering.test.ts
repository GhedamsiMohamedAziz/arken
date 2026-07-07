/**
 * Integration tests for the usage meter ledger: idempotency-key guarantee
 * against the real DB. Converted from the legacy tsx script
 * test/metering.test.ts.
 *
 * Requires Postgres (DATABASE_URL). Skipped automatically when no database is
 * available (VITEST_NO_DB is set by vitest.setup.ts when DATABASE_URL is
 * absent, e.g. in the CI unit job). Creates its own throwaway tenant and
 * removes everything it wrote.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MeterKind } from "@prisma/client";
// Importing prisma/metering is side-effect free: PrismaClient connects lazily
// on the first query, and skipped suites never query.
import { prisma } from "../prisma";
import { recordUsage } from "./metering";

const noDb = !process.env.DATABASE_URL || process.env.VITEST_NO_DB === "1";

describe.skipIf(noDb)("billing/metering ledger (DB)", () => {
  let tenantId: string;
  let prefix: string;

  beforeAll(async () => {
    const tenant = await prisma.tenant.create({
      data: {
        name: "vitest metering (throwaway)",
        slug: `vitest-metering-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      },
      select: { id: true },
    });
    tenantId = tenant.id;
    prefix = `test:metering:${tenantId}`;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.usageRecord.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  it("a duplicate idempotencyKey is a silent no-op (exactly one row)", async () => {
    const key = `${prefix}:fixed`;
    await recordUsage({ tenantId, meter: MeterKind.RUNS, quantity: 1, idempotencyKey: key });
    await recordUsage({ tenantId, meter: MeterKind.RUNS, quantity: 1, idempotencyKey: key });
    const count = await prisma.usageRecord.count({ where: { idempotencyKey: key } });
    expect(count).toBe(1);
  });

  it("a distinct idempotencyKey creates a row with meter, quantity and cost", async () => {
    const key = `${prefix}:compute`;
    await recordUsage({
      tenantId,
      meter: MeterKind.COMPUTE_MINUTES,
      quantity: 2.5,
      costUsd: 0.01,
      idempotencyKey: key,
    });
    const rec = await prisma.usageRecord.findUnique({ where: { idempotencyKey: key } });
    expect(rec).not.toBeNull();
    expect(rec!.meter).toBe("COMPUTE_MINUTES");
    expect(Number(rec!.quantity)).toBe(2.5);
    expect(Number(rec!.costUsd)).toBe(0.01);
    expect(rec!.periodStart.getUTCDate()).toBe(1); // defaults to start of month (UTC)
  });
});
