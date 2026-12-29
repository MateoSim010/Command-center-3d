import type { ModelInfo, TokenUsage } from './types.js';

/**
 * Estimated cost of one reply at list prices. Cache writes are billed at 1.25× input
 * (5-minute TTL). Returned as a number of USD rounded to 6 decimals (stored as numeric).
 */
export function costUsd(model: ModelInfo, usage: TokenUsage): number {
  const perToken = (pricePerMTok: number) => pricePerMTok / 1_000_000;
  const cost =
    usage.inputTokens * perToken(model.inputPricePerMTok) +
    usage.cacheCreationInputTokens * perToken(model.inputPricePerMTok * 1.25) +
    usage.cacheReadInputTokens * perToken(model.cacheReadPricePerMTok) +
    usage.outputTokens * perToken(model.outputPricePerMTok);
  return Math.round(cost * 1e6) / 1e6;
}
