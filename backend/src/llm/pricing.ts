export type ProviderName = "anthropic" | "openai";

export interface ModelPricing {
  provider: ProviderName;
  inPerMTok: number; // USD per 1M input tokens
  outPerMTok: number; // USD per 1M output tokens
}

/**
 * Editable pricing map. Unknown models are charged 0 with a warning —
 * add new models here as they ship.
 */
export const PRICING: Record<string, ModelPricing> = {
  "claude-sonnet-4-6": { provider: "anthropic", inPerMTok: 3, outPerMTok: 15 },
  "claude-opus-4-8": { provider: "anthropic", inPerMTok: 15, outPerMTok: 75 },
  "claude-haiku-4-5": { provider: "anthropic", inPerMTok: 1, outPerMTok: 5 },
  "gpt-4o": { provider: "openai", inPerMTok: 2.5, outPerMTok: 10 },
  "gpt-4o-mini": { provider: "openai", inPerMTok: 0.15, outPerMTok: 0.6 },
};

export function pricingFor(model: string): ModelPricing | undefined {
  return PRICING[model];
}

/** Cost in USD for a single call, 6-decimal precision. */
export function computeCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const p = pricingFor(model);
  if (!p) return 0;
  const cost = (inputTokens * p.inPerMTok) / 1e6 + (outputTokens * p.outPerMTok) / 1e6;
  return Math.round(cost * 1e6) / 1e6;
}

/** Best-effort provider inference for models missing from PRICING. */
export function inferProvider(model: string): ProviderName {
  return model.startsWith("claude") ? "anthropic" : "openai";
}
