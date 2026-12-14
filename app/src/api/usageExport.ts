import { parseUsageLedger, type UsageLedger } from './usageLedger';
import { endpointStatsDay } from './providerStats';
import { reportIdentity } from './reportIdentity';

/** 与健康报告共用匿名编号规则，显式字段投影，绝不序列化原始配置。 */
export function buildUsageReport(ledger: UsageLedger, days = 7, now = Date.now()) {
  if (!Number.isInteger(days) || days < 1 || days > 60) throw new Error('统计天数必须为 1–60');
  const safe = parseUsageLedger(JSON.stringify(ledger));
  const today = Date.parse(`${endpointStatsDay(now)}T00:00:00Z`);
  if (!Number.isFinite(today)) throw new Error('统计日期无效');
  const provider = reportIdentity();
  const model = reportIdentity();
  const session = reportIdentity();
  const rows = safe.entries.filter(row => {
    const age = (today - Date.parse(`${row.day}T00:00:00Z`)) / 86400000;
    return age >= 0 && age < days;
  }).map(row => ({ day: row.day, purpose: row.purpose, provider: provider(row.providerId),
    model: model(JSON.stringify([row.providerId, row.model])), session: row.sessionIds[0] ? session(row.sessionIds[0]) : null,
    ...(row.modelType ? { modelType: row.modelType } : {}),
    requests: row.requests, failures: row.failures, cancelledRequests: row.cancelledRequests,
    inputTokens: row.inputTokens, outputTokens: row.outputTokens, cost: row.cost,
    failureRetryCost: row.failureRetryCost ?? 0,
    failureRetryUnknownRequests: row.failureRetryUnknownRequests ?? row.failures + row.cancelledRequests,
    retryRequests: row.retryRequests ?? 0,
    ...(row.usdCost !== undefined ? { usdCost: row.usdCost } : {}),
    unpricedRequests: row.unpricedRequests, estimatedRequests: row.estimatedRequests }));
  return { days, expiredRequests: safe.expiredRequests, omittedRequests: safe.omittedRequests,
    identityMode: 'report-local-anonymous' as const, rows };
}

export function exportUsage(ledger: UsageLedger, format: 'json' | 'csv', days = 7, now = Date.now()): string {
  const report = buildUsageReport(ledger, days, now);
  if (format === 'json') return JSON.stringify(report, null, 2) + '\n';
  if (format !== 'csv') throw new Error('未知导出格式');
  const fields = ['day', 'purpose', 'provider', 'model', 'modelType', 'session', 'requests', 'failures', 'cancelledRequests', 'inputTokens', 'outputTokens', 'cost', 'usdCost', 'unpricedRequests', 'estimatedRequests', 'failureRetryCost', 'failureRetryUnknownRequests', 'retryRequests'] as const;
  // 所有字符串均为经过校验的日期/用途枚举，用户输入仅以数字匿名编号输出。
  const metadata = [report.days, report.expiredRequests, report.omittedRequests, report.identityMode].join(',');
  const header = ['recordType', ...fields, 'days', 'expiredRequests', 'omittedRequests', 'identityMode'].join(',');
  // 即使没有数据行也保留范围与省略计数；summary 行不能当成一次请求求和。
  const summary = ['summary', ...fields.map(() => ''), metadata].join(',');
  return [header, summary, ...report.rows.map(row => ['usage', ...fields.map(field => row[field] ?? ''), metadata].join(','))].join('\r\n') + '\r\n';
}
