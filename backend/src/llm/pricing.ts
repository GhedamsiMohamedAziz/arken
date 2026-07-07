import { prisma } from "../prisma";

export type ProviderName = "anthropic" | "openai";

export interface PricingEntry {
  provider: ProviderName;
  inPerMTok: number; // USD per 1M input tokens
  outPerMTok: number; // USD per 1M output tokens
  enabled: boolean;
}

/** Pricing resolved for a specific requested model. */
export interface ResolvedPricing {
  provider: ProviderName;
  inPerMTok: number;
  outPerMTok: number;
  /** False when the requested model has no ModelPricing row — prices are then
   *  the margin fallback (most expensive known model). */
  known: boolean;
  /** The ModelPricing row the prices come from (≠ requested model on fallback). */
  billedAs: string;
}

/**
 * Built-in defaults, seeded into ModelPricing at boot with a create-only
 * upsert (admin edits always win). The DB is the runtime source of truth —
 * this map only bootstraps it and provides a last-resort fallback when the
 * table is empty.
 */
export const DEFAULT_PRICING: Record<
  string,
  { provider: ProviderName; inPerMTok: number; outPerMTok: number }
> = {
  "claude-sonnet-4-6": { provider: "anthropic", inPerMTok: 3, outPerMTok: 15 },
  "claude-sonnet-5": { provider: "anthropic", inPerMTok: 3, outPerMTok: 15 },
  "claude-opus-4-8": { provider: "anthropic", inPerMTok: 15, outPerMTok: 75 },
  "claude-haiku-4-5": { provider: "anthropic", inPerMTok: 1, outPerMTok: 5 },
  "gpt-4o": { provider: "openai", inPerMTok: 2.5, outPerMTok: 10 },
  "gpt-4o-mini": { provider: "openai", inPerMTok: 0.15, outPerMTok: 0.6 },
};

/** Seeds the ModelPricing table with the defaults. Create-only: an existing
 *  row (possibly edited or disabled by an admin) is never touched. */
export async function seedModelPricing(): Promise<void> {
  for (const [model, p] of Object.entries(DEFAULT_PRICING)) {
    await prisma.modelPricing.upsert({
      where: { model },
      update: {},
      create: {
        model,
        provider: p.provider,
        inputPerMTokUsd: p.inPerMTok,
        outputPerMTokUsd: p.outPerMTok,
        enabled: true,
      },
    });
  }
  invalidatePricingCache();
}

/* 60s in-memory cache over the ModelPricing table. */
const CACHE_TTL_MS = 60_000;
let cache: { at: number; map: Map<string, PricingEntry> } | null = null;

/** Drops the cache — call after any admin mutation so changes apply at once. */
export function invalidatePricingCache(): void {
  cache = null;
}

async function pricingMap(): Promise<Map<string, PricingEntry>> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.map;
  const rows = await prisma.modelPricing.findMany();
  const map = new Map<string, PricingEntry>(
    rows.map((r) => [
      r.model,
      {
        provider: (r.provider === "anthropic" ? "anthropic" : "openai") as ProviderName,
        inPerMTok: Number(r.inputPerMTokUsd),
        outPerMTok: Number(r.outputPerMTokUsd),
        enabled: r.enabled,
      },
    ])
  );
  cache = { at: Date.now(), map };
  return map;
}

/** Models an agent may be configured with (known AND enabled), sorted. */
export async function getEnabledModels(): Promise<string[]> {
  const map = await pricingMap();
  return [...map.entries()]
    .filter(([, e]) => e.enabled)
    .map(([model]) => model)
    .sort();
}

/**
 * Resolves pricing for a model. NEVER silently returns $0 for an unknown
 * model: when the model has no ModelPricing row, `known` is false and the
 * prices are the margin fallback — the most expensive known model. The caller
 * decides whether to reject (quota enforcement) or warn and bill the fallback.
 */
export async function resolvePricing(model: string): Promise<ResolvedPricing> {
  const map = await pricingMap();
  const entry = map.get(model);
  if (entry) {
    return {
      provider: entry.provider,
      inPerMTok: entry.inPerMTok,
      outPerMTok: entry.outPerMTok,
      known: true,
      billedAs: model,
    };
  }

  // Margin fallback: most expensive known model (by input+output rate).
  let priciest: { model: string; entry: PricingEntry } | null = null;
  for (const [m, e] of map) {
    if (
      !priciest ||
      e.inPerMTok + e.outPerMTok > priciest.entry.inPerMTok + priciest.entry.outPerMTok
    ) {
      priciest = { model: m, entry: e };
    }
  }
  if (priciest) {
    return {
      provider: inferProvider(model),
      inPerMTok: priciest.entry.inPerMTok,
      outPerMTok: priciest.entry.outPerMTok,
      known: false,
      billedAs: priciest.model,
    };
  }

  // Empty table (pre-seed edge case): fall back to the priciest default.
  let fallback: { model: string; inPerMTok: number; outPerMTok: number } | null = null;
  for (const [m, p] of Object.entries(DEFAULT_PRICING)) {
    if (!fallback || p.inPerMTok + p.outPerMTok > fallback.inPerMTok + fallback.outPerMTok) {
      fallback = { model: m, inPerMTok: p.inPerMTok, outPerMTok: p.outPerMTok };
    }
  }
  return {
    provider: inferProvider(model),
    inPerMTok: fallback!.inPerMTok,
    outPerMTok: fallback!.outPerMTok,
    known: false,
    billedAs: fallback!.model,
  };
}

/** Cost in USD for a single call, 6-decimal precision. */
export function computeCostUsd(
  pricing: { inPerMTok: number; outPerMTok: number },
  inputTokens: number,
  outputTokens: number
): number {
  const cost =
    (inputTokens * pricing.inPerMTok) / 1e6 + (outputTokens * pricing.outPerMTok) / 1e6;
  return Math.round(cost * 1e6) / 1e6;
}

/** Best-effort provider inference for models missing from the catalog. */
export function inferProvider(model: string): ProviderName {
  return model.startsWith("claude") ? "anthropic" : "openai";
}
