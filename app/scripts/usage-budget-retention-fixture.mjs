import { appendUsage, MAX_USAGE_BUCKETS, parseUsageLedger } from '../src/api/usageLedger.ts';

export const NOW = new Date(2026, 9, 29, 12).getTime();
export const DAY_MS = 86_400_000;
export const PRICING = { inputPerMillion: 1, outputPerMillion: 0 };
export const EVENT = { providerId: 'fixture', model: 'next', probe: false, outcome: 'success',
  durationMs: 1, usage: { inputTokens: 250_000, outputTokens: 0 } };

export function fullLedger(day = NOW, unpriced = false) {
  const seed = appendUsage(parseUsageLedger(null), EVENT, 'development', undefined, PRICING, day).entries[0];
  const entries = Array.from({ length: MAX_USAGE_BUCKETS }, (_, index) => ({
    ...seed, model: `model-${index}`, cost: 0, inputTokens: 0, sessionIds: [],
  }));
  entries.at(-1).cost = unpriced ? 0 : 2;
  entries.at(-1).unpricedRequests = unpriced ? 1 : 0;
  return { entries, omittedRequests: 0, expiredRequests: 0 };
}
