import type { LanguageModelV4Usage } from '@ai-sdk/provider';

export type Prices = { input?: number; cachedInput?: number; output?: number };

export function estimateCost(price: Prices | undefined, input: number, output: number, cached?: number) {
  if (price?.input === undefined || price.output === undefined) return undefined;
  const hits = cached ?? 0;
  return ((input - hits) * price.input + hits * (price.cachedInput ?? price.input)
    + output * price.output) / 1_000_000;
}

export function readUsage(usage: LanguageModelV4Usage) {
  const { raw } = usage;
  const chat = raw && ('prompt_tokens' in raw || 'completion_tokens' in raw);
  const input = chat && raw.prompt_tokens == null ? undefined : usage.inputTokens.total;
  const output = chat && raw.completion_tokens == null ? undefined : usage.outputTokens.total;
  // Both chat adapters normalize missing hit counts to zero.
  const details = raw?.prompt_tokens_details ?? raw?.input_tokens_details;
  const reported = raw?.prompt_cache_hit_tokens ??
    (details && typeof details === 'object' && 'cached_tokens' in details ? details.cached_tokens : undefined);
  const hits = reported ?? (raw && !usage.inputTokens.cacheRead ? undefined : usage.inputTokens.cacheRead);
  const cached = typeof hits === 'number' && Number.isSafeInteger(hits) && hits >= 0 &&
    input !== undefined && hits <= input ? hits : undefined;
  return {
    input, output, cached,
    missed: input !== undefined && cached !== undefined ? input - cached : undefined,
    tokens: input !== undefined && output !== undefined ? input + output : undefined,
  };
}

export function cacheLabel(input: number, cached: number) {
  return input > 0 ? '缓存 ' + (100 * cached / input).toFixed(1) + '%' : '缓存 —';
}
