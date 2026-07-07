/**
 * Unit tests for LLM pricing: cost computation, provider inference, and the
 * DB-backed resolvePricing (prisma mocked — no database needed). The mock
 * returns controlled ModelPricing rows so the margin-fallback behavior for
 * unknown models is tested deterministically.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../prisma", () => ({
  prisma: { modelPricing: { findMany: vi.fn() } },
}));

import { prisma } from "../prisma";
import {
  DEFAULT_PRICING,
  computeCostUsd,
  inferProvider,
  invalidatePricingCache,
  resolvePricing,
} from "./pricing";

const findMany = vi.mocked(prisma.modelPricing.findMany);

const ROWS = [
  {
    model: "claude-sonnet-4-6",
    provider: "anthropic",
    inputPerMTokUsd: 3,
    outputPerMTokUsd: 15,
    enabled: true,
  },
  {
    model: "claude-opus-4-8",
    provider: "anthropic",
    inputPerMTokUsd: 15,
    outputPerMTokUsd: 75,
    enabled: true,
  },
  {
    model: "gpt-4o-mini",
    provider: "openai",
    inputPerMTokUsd: 0.15,
    outputPerMTokUsd: 0.6,
    enabled: false,
  },
] as never[];

beforeEach(() => {
  invalidatePricingCache(); // module-level 60s cache — reset between tests
  findMany.mockReset();
  findMany.mockResolvedValue(ROWS);
});

describe("DEFAULT_PRICING", () => {
  it("every default has positive per-MTok rates and a known provider", () => {
    expect(Object.keys(DEFAULT_PRICING).length).toBeGreaterThan(0);
    for (const [model, p] of Object.entries(DEFAULT_PRICING)) {
      expect(p.inPerMTok, model).toBeGreaterThan(0);
      expect(p.outPerMTok, model).toBeGreaterThan(0);
      expect(["anthropic", "openai"]).toContain(p.provider);
    }
  });

  it("output tokens are never cheaper than input tokens", () => {
    for (const [model, p] of Object.entries(DEFAULT_PRICING)) {
      expect(p.outPerMTok, model).toBeGreaterThanOrEqual(p.inPerMTok);
    }
  });
});

describe("computeCostUsd", () => {
  it("charges per-1M-token rates exactly", () => {
    expect(computeCostUsd({ inPerMTok: 3, outPerMTok: 15 }, 1_000_000, 1_000_000)).toBe(18);
    expect(computeCostUsd({ inPerMTok: 2.5, outPerMTok: 10 }, 1_000_000, 1_000_000)).toBe(12.5);
  });

  it("scales linearly with token counts", () => {
    // 500k in at $1/MTok = $0.5; 200k out at $5/MTok = $1
    expect(computeCostUsd({ inPerMTok: 1, outPerMTok: 5 }, 500_000, 200_000)).toBe(1.5);
  });

  it("rounds to 6-decimal precision", () => {
    // (1234*0.15 + 5678*0.6) / 1e6 = 0.0035919 → 0.003592
    expect(computeCostUsd({ inPerMTok: 0.15, outPerMTok: 0.6 }, 1234, 5678)).toBe(0.003592);
  });

  it("zero tokens cost zero", () => {
    expect(computeCostUsd({ inPerMTok: 15, outPerMTok: 75 }, 0, 0)).toBe(0);
  });
});

describe("resolvePricing", () => {
  it("known model: returns its row, known=true, billedAs itself", async () => {
    const p = await resolvePricing("claude-sonnet-4-6");
    expect(p).toEqual({
      provider: "anthropic",
      inPerMTok: 3,
      outPerMTok: 15,
      known: true,
      billedAs: "claude-sonnet-4-6",
    });
  });

  it("unknown model: NEVER $0 — margin fallback to the priciest known model", async () => {
    const p = await resolvePricing("model-that-does-not-exist");
    expect(p.known).toBe(false);
    expect(p.billedAs).toBe("claude-opus-4-8"); // priciest row (15 + 75)
    expect(p.inPerMTok).toBe(15);
    expect(p.outPerMTok).toBe(75);
    expect(p.provider).toBe("openai"); // inferred from the requested name
  });

  it("unknown claude-* model: provider inferred as anthropic", async () => {
    const p = await resolvePricing("claude-future-model");
    expect(p.known).toBe(false);
    expect(p.provider).toBe("anthropic");
  });

  it("empty ModelPricing table: falls back to the priciest built-in default", async () => {
    findMany.mockResolvedValue([]);
    const p = await resolvePricing("anything");
    expect(p.known).toBe(false);
    expect(p.billedAs).toBe("claude-opus-4-8"); // priciest DEFAULT_PRICING entry
    expect(p.inPerMTok).toBe(15);
    expect(p.outPerMTok).toBe(75);
  });

  it("caches the pricing map until invalidated", async () => {
    await resolvePricing("claude-sonnet-4-6");
    await resolvePricing("claude-opus-4-8");
    expect(findMany).toHaveBeenCalledTimes(1); // second call served from cache
    invalidatePricingCache();
    await resolvePricing("claude-sonnet-4-6");
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});

describe("inferProvider", () => {
  it("claude-prefixed models are anthropic", () => {
    expect(inferProvider("claude-sonnet-4-6")).toBe("anthropic");
    expect(inferProvider("claude-next-99")).toBe("anthropic");
  });

  it("everything else falls back to openai", () => {
    expect(inferProvider("gpt-4o")).toBe("openai");
    expect(inferProvider("o3-mini")).toBe("openai");
    expect(inferProvider("")).toBe("openai");
  });
});
