import { endpointStatsDay, ENDPOINT_STATS_DAYS, type EndpointDayStats } from './providerStats';
import { USAGE_RETENTION_DAYS, type UsageEntry, type UsageLedger } from './usageLedger';

export type UsageDimension = 'purpose' | 'model' | 'provider' | 'session' | 'day';
export type UsageTotals = Pick<UsageEntry, 'requests' | 'failures' | 'cancelledRequests' | 'inputTokens' | 'outputTokens' | 'cost' | 'usdCost' | 'unpricedRequests' | 'estimatedRequests'>;
export interface UsageGroup extends UsageTotals { key: string; providerId?: string; model?: string; sessionId?: string }
const fields = ['requests', 'failures', 'cancelledRequests', 'inputTokens', 'outputTokens', 'cost', 'unpricedRequests', 'estimatedRequests'] as const;
const empty = (): UsageTotals => ({ requests: 0, failures: 0, cancelledRequests: 0, inputTokens: 0, outputTokens: 0, cost: 0, unpricedRequests: 0, estimatedRequests: 0 });
const ordinal = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86400000;
/** 健康统计只保留 14 天；加权平均，不是各桶平均值的平均，也不是 P50。 */
export function usageLatency(rows: readonly EndpointDayStats[], providerId: string, model: string | undefined, days: number, now = Date.now()) {
  if (!Number.isInteger(days) || days < 1 || days > USAGE_RETENTION_DAYS) throw new Error('统计天数必须为 1–60');
  const availableDays = Math.min(days, ENDPOINT_STATS_DAYS);
  const today = ordinal(endpointStatsDay(now));
  let sum = 0;
  let samples = 0;
  for (const row of rows) {
    const age = today - ordinal(row.day);
    if (row.providerId !== providerId || (model !== undefined && row.model !== model) || !(age >= 0 && age < availableDays)) continue;
    sum += row.latencySum;
    samples += row.latencySamples;
  }
  if (!Number.isFinite(sum) || !Number.isSafeInteger(samples)) throw new Error('延迟汇总超出安全范围');
  return { averageMs: samples ? sum / samples : undefined, samples, availableDays };
}
function add(total: UsageTotals, entry: UsageTotals): void {
  if (entry.usdCost !== undefined) {
    total.usdCost = (total.usdCost ?? 0) + entry.usdCost;
    if (!Number.isFinite(total.usdCost)) throw new Error('美元用量汇总超出安全范围');
  }
  for (const field of fields) {
    const value = total[field] + entry[field];
    if (!Number.isFinite(value) || (field !== 'cost' && !Number.isSafeInteger(value))) throw new Error('用量汇总超出安全范围');
    total[field] = value;
  }
}

/** UI/CLI 共用；输入须经过台账校验。不将无会话请求分摊给任意会话。 */
export function summarizeUsage(ledger: UsageLedger, by: UsageDimension, days = 7, now = Date.now()) {
  if (!Number.isInteger(days) || days < 1 || days > USAGE_RETENTION_DAYS) throw new Error('统计天数必须为 1–60');
  if (!['purpose', 'model', 'provider', 'session', 'day'].includes(by)) throw new Error('未知用量统计维度');
  const today = ordinal(endpointStatsDay(now));
  if (!Number.isFinite(today)) throw new Error('统计日期无效');
  const total = empty();
  const groups = new Map<string, UsageGroup>();
  if (by === 'day') {
    for (let offset = days - 1; offset >= 0; offset--) {
      const key = new Date((today - offset) * 86400000).toISOString().slice(0, 10);
      groups.set(key, { key, ...empty() });
    }
  }
  for (const entry of ledger.entries) {
    const age = today - ordinal(entry.day);
    if (age < 0 || age >= days) continue;
    add(total, entry);
    const key = by === 'model' ? JSON.stringify([entry.providerId, entry.model])
      : by === 'session' ? JSON.stringify(entry.sessionIds[0] ?? null)
      : by === 'provider' ? entry.providerId : by === 'day' ? entry.day : entry.purpose;
    const group = groups.get(key) ?? { key, ...empty(),
      ...(by === 'model' ? { providerId: entry.providerId, model: entry.model } : {}),
      ...(by === 'session' && entry.sessionIds[0] ? { sessionId: entry.sessionIds[0] } : {}) };
    add(group, entry);
    groups.set(key, group);
  }
  const rows = [...groups.values()].sort(by === 'day' ? (a, b) => a.key.localeCompare(b.key)
    : (a, b) => b.cost - a.cost || b.requests - a.requests || a.key.localeCompare(b.key));
  return { days, total, rows, expiredRequests: ledger.expiredRequests, omittedRequests: ledger.omittedRequests };
}
