import { endpointStatsDay } from './providerStats';
import type { UsageEntry, UsageLedger } from './usageLedger';
import { summarizeUsage } from './usageSummary';
import { usageDashboardData } from './usageDashboard';
const MAX_IDE_USAGE_TREND_CHARS = 320 * 1024;

/** 今日与趋势分别汇总；本地日期沿用台账，不把近七日数据误标为今日。 */
export function usageOverviewData(ledger: UsageLedger, days = 7, now = Date.now()) {
  const summary = summarizeUsage(ledger, 'day', days, now);
  const today = { day: endpointStatsDay(now), total: summarizeUsage(ledger, 'day', 1, now).total };
  const dates = new Set(summary.rows.map(row => row.key));
  const groups = new Map<string, UsageEntry[]>();
  for (const row of ledger.entries) {
    if (!dates.has(row.day)) continue;
    const key = JSON.stringify([row.day, row.providerId]);
    const entries = groups.get(key) ?? [];
    entries.push(row); groups.set(key, entries);
  }
  // 只投影供应商逐日合计，不传会话ID、模型或预算回执；桶数不会超过原台账上限。
  const entries: UsageEntry[] = [...groups.values()].map(rows => ({
    day: rows[0].day, providerId: rows[0].providerId, model: 'daily-total', purpose: 'chat', sessionIds: [],
    ...summarizeUsage({ entries: rows, expiredRequests: 0, omittedRequests: 0 }, 'provider', days, now).total,
  }));
  const trendLedger = { entries, expiredRequests: ledger.expiredRequests,
    omittedRequests: ledger.omittedRequests } satisfies UsageLedger;
  // 为512KiB宿主帧保留信封余量；供应商过多时仍返回真实每日总量，不能卡死整个设置页。
  const trendLimited = new TextEncoder().encode(JSON.stringify(trendLedger)).byteLength > MAX_IDE_USAGE_TREND_CHARS;
  return { summary, today, dashboard: usageDashboardData(ledger, days, now),
    ...(trendLimited ? { trendLimited: true, trendLedger: undefined } : { trendLedger }) };
}
