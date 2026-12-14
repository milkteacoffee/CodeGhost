import type { UsageEntry, UsageLedger } from './usageLedger';
import { summarizeUsage, type UsageGroup, type UsageTotals } from './usageSummary';

export const MAX_PROVIDER_TREND_LINES = 6;
export const PROVIDER_TREND_METRICS = { tokens: 'Token 用量', requests: '请求次数', cost: '已计价花费' } as const;
export type ProviderTrendMetric = keyof typeof PROVIDER_TREND_METRICS;
export interface ProviderTrendLine {
  key: string;
  providerId?: string;
  providerCount: number;
  total: UsageTotals;
  points: Array<UsageGroup & { value: number | null }>;
}

export function providerTrendValue(total: UsageTotals, metric: ProviderTrendMetric): number | null {
  if (metric === 'tokens') {
    const tokens = total.inputTokens + total.outputTokens;
    if (!Number.isSafeInteger(tokens)) throw new Error('Token 总量超出安全范围');
    return tokens;
  }
  if (metric === 'cost') return total.cost === 0 && total.unpricedRequests > 0 ? null : total.cost;
  return total.requests;
}

export function buildProviderUsageTrend(ledger: UsageLedger, metric: ProviderTrendMetric = 'tokens',
  days = 7, providerId?: string, now = Date.now()) {
  if (!Object.hasOwn(PROVIDER_TREND_METRICS, metric)) throw new Error('未知趋势指标');
  const summary = summarizeUsage(ledger, 'provider', days, now);
  const providers = summary.rows.map(row => ({ providerId: row.key, total: row }));
  const ranked = [...providers].sort((first, second) =>
    (providerTrendValue(second.total, metric) ?? 0) - (providerTrendValue(first.total, metric) ?? 0)
    || second.total.requests - first.total.requests || first.providerId.localeCompare(second.providerId));
  const selected = providerId === undefined
    ? ranked.slice(0, ranked.length > MAX_PROVIDER_TREND_LINES ? MAX_PROVIDER_TREND_LINES - 1 : MAX_PROVIDER_TREND_LINES)
    : ranked.filter(provider => provider.providerId === providerId);
  const selectedIds = new Set(selected.map(provider => provider.providerId));
  const otherCount = providerId === undefined ? providers.length - selected.length : 0;
  const entries = new Map<string, UsageEntry[]>(selected.map(provider => [provider.providerId, []]));
  const otherEntries: UsageEntry[] = [];
  for (const entry of ledger.entries) {
    if (selectedIds.has(entry.providerId)) entries.get(entry.providerId)!.push(entry);
    else if (otherCount > 0) otherEntries.push(entry);
  }
  const groups: Array<{ key: string; providerId?: string; providerCount: number; entries: UsageEntry[] }> = selected.map(provider => ({ key: 'provider:' + provider.providerId, providerId: provider.providerId,
    providerCount: 1, entries: entries.get(provider.providerId)! }));
  if (otherCount > 0) groups.push({ key: 'other', providerId: undefined, providerCount: otherCount, entries: otherEntries });
  const series: ProviderTrendLine[] = groups.map(group => {
    const daily = summarizeUsage({ entries: group.entries, expiredRequests: 0, omittedRequests: 0 }, 'day', days, now);
    return { key: group.key, providerId: group.providerId, providerCount: group.providerCount, total: daily.total,
      points: daily.rows.map(row => ({ ...row, value: providerTrendValue(row, metric) })) };
  });
  const dates = summarizeUsage({ entries: [], expiredRequests: 0, omittedRequests: 0 }, 'day', days, now).rows.map(row => row.key);
  return { dates, providers, series, otherCount, expiredRequests: summary.expiredRequests, omittedRequests: summary.omittedRequests };
}
