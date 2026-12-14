import { endpointStatsDay } from './providerStats';
import { summarizeUsage, type UsageTotals } from './usageSummary';
import { USAGE_RETENTION_DAYS, type UsageLedger } from './usageLedger';
import { redactCredentialText } from './credentialRedaction';

export const DASHBOARD_MODEL_LIMIT = 6;
export const USAGE_SERIES_COLORS = ['#5786fe', '#a78bfa', '#34b68d', '#e4a549', '#e079a4', '#43b5c7', '#92939c'];
export type ActivityMode = 'daily' | 'weekly' | 'cumulative';
export interface UsageDashboardData {
  days: number; today: { day: string; total: UsageTotals; models: number };
  total: UsageTotals; dates: string[]; tokens: number[];
  activity: { dates: string[]; tokens: number[] };
  models: Array<{ key: string; name: string; provider: string; tokens: number; points: number[] }>;
  expiredRequests: number; omittedRequests: number;
}

/** 双端共用有界模型投影，不携带会话、提示词、密钥或原始请求。 */
export function usageDashboardData(ledger: UsageLedger, days = USAGE_RETENTION_DAYS, now = Date.now()): UsageDashboardData {
  const daily = summarizeUsage(ledger, 'day', days, now);
  const summary = summarizeUsage(ledger, 'model', days, now);
  const today = summarizeUsage(ledger, 'model', 1, now);
  const activity = days === USAGE_RETENTION_DAYS ? daily : summarizeUsage(ledger, 'day', USAGE_RETENTION_DAYS, now);
  const dates = daily.rows.map(row => row.key);
  const dateIndex = new Map(dates.map((day, index) => [day, index]));
  const ranked = [...summary.rows].sort((a, b) => b.inputTokens + b.outputTokens - a.inputTokens - a.outputTokens
    || a.key.localeCompare(b.key));
  const models = ranked.slice(0, DASHBOARD_MODEL_LIMIT).map((row, index) => ({
    key: `model-${index}`, name: redactCredentialText(row.model ?? '').slice(0, 120) || '未命名模型',
    provider: redactCredentialText(row.providerId ?? '').slice(0, 80),
    tokens: row.inputTokens + row.outputTokens, points: dates.map(() => 0),
  }));
  const modelIndex = new Map(ranked.slice(0, DASHBOARD_MODEL_LIMIT).map((row, index) => [row.key, index]));
  if (ranked.length > DASHBOARD_MODEL_LIMIT) {
    models.push({ key: 'other-models', name: '其他模型', provider: '', tokens: ranked.slice(DASHBOARD_MODEL_LIMIT)
      .reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0), points: dates.map(() => 0) });
  }
  for (const entry of ledger.entries) {
    const day = dateIndex.get(entry.day);
    if (day === undefined) { continue; }
    const model = models[modelIndex.get(JSON.stringify([entry.providerId, entry.model])) ?? DASHBOARD_MODEL_LIMIT];
    if (model) { model.points[day] += entry.inputTokens + entry.outputTokens; }
  }
  return { days, today: { day: endpointStatsDay(now), total: today.total, models: today.rows.length }, total: daily.total,
    dates, tokens: daily.rows.map(row => row.inputTokens + row.outputTokens), models,
    activity: { dates: activity.rows.map(row => row.key), tokens: activity.rows.map(row => row.inputTokens + row.outputTokens) },
    expiredRequests: daily.expiredRequests, omittedRequests: daily.omittedRequests };
}

/** 周聚合以周一为界；累计值从所选保留窗口首日开始，不伪造全年历史。 */
export function usageActivity(data: Pick<UsageDashboardData, 'dates' | 'tokens'>, mode: ActivityMode) {
  const cells: Array<{ from: string; to: string; tokens: number }> = [];
  let cumulative = 0;
  for (let index = 0; index < data.dates.length; index++) {
    const day = data.dates[index];
    const tokens = data.tokens[index];
    cumulative += tokens;
    const monday = new Date(day + 'T00:00:00Z').getUTCDay() === 1;
    if (mode === 'weekly' && cells.length && !monday) {
      cells[cells.length - 1].to = day; cells[cells.length - 1].tokens += tokens;
    } else { cells.push({ from: day, to: day, tokens: mode === 'cumulative' ? cumulative : tokens }); }
  }
  return cells;
}

/** 平滑折线只连接实际聚合的采样点；面积从零基线闭合。 */
export function usageModelPath(values: readonly number[], maximum: number, area = false): string {
  if (!values.length) { return ''; }
  const left = 52, right = 704, top = 16, bottom = 204;
  const x = (index: number) => left + (values.length === 1 ? .5 : index / (values.length - 1)) * (right - left);
  const y = (value: number) => bottom - value / Math.max(1, maximum) * (bottom - top);
  let path = `M${x(0)},${y(values[0])}`;
  for (let index = 1; index < values.length; index++) {
    const middle = (x(index - 1) + x(index)) / 2;
    path += ` C${middle},${y(values[index - 1])} ${middle},${y(values[index])} ${x(index)},${y(values[index])}`;
  }
  return area ? `${path} L${x(values.length - 1)},${bottom} L${x(0)},${bottom} Z` : path;
}
