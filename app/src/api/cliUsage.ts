import { readUsageLedger } from './usageLedger';
import { summarizeUsage } from './usageSummary';
import { reportIdentity } from './reportIdentity';

/** 所有输出格式均只使用报告内匿名编号，不泄漏自定义名称与终端控制序列。 */
export function cliUsage(days = 7, by = 'purpose', format = 'table') {
  if (!Number.isInteger(days) || days < 1 || days > 60 || !['purpose', 'model', 'session'].includes(by)
    || !['table', 'json', 'csv'].includes(format)) return { exitCode: 2, output: '参数无效：days 1–60，by purpose|model|session，format table|json|csv\n' };
  const summary = summarizeUsage(readUsageLedger(), by as 'purpose' | 'model' | 'session', days);
  const identity = reportIdentity();
  const rows = summary.rows.map(row => ({ group: by === 'purpose' ? row.key
    : by === 'session' && !row.sessionId ? 'unassigned' : `${by}-${identity(row.key)}`,
    requests: row.requests, failures: row.failures, cancelled: row.cancelledRequests,
    inputTokens: row.inputTokens, outputTokens: row.outputTokens, cost: row.cost,
    unpriced: row.unpricedRequests, estimated: row.estimatedRequests }));
  const metadata = { days, by, identityMode: 'report-local-anonymous', expiredRequests: summary.expiredRequests, omittedRequests: summary.omittedRequests };
  if (format === 'json') return { exitCode: 0, output: JSON.stringify({ ...metadata, total: summary.total, rows }, null, 2) + '\n' };
  const fields = ['group', 'requests', 'failures', 'cancelled', 'inputTokens', 'outputTokens', 'cost', 'unpriced', 'estimated'] as const;
  if (format === 'csv') {
    const meta = [days, by, metadata.expiredRequests, metadata.omittedRequests, metadata.identityMode];
    return { exitCode: 0, output: [
      ['recordType', ...fields, 'days', 'by', 'expiredRequests', 'omittedRequests', 'identityMode'].join(','),
      ['summary', ...fields.map(() => ''), ...meta].join(','),
      ...rows.map(row => ['usage', ...fields.map(field => row[field]), ...meta].join(',')),
    ].join('\r\n') + '\r\n' };
  }
  return { exitCode: 0, output: `近 ${days} 天；报告内匿名编号；非供应商账单\n`
    + `总成本 ¥${summary.total.cost.toFixed(4)}；${summary.total.unpricedRequests} 次未定价，实际花费可能更高；${summary.total.estimatedRequests} 次估算\n`
    + `过期请求 ${summary.expiredRequests}；容量淘汰 ${summary.omittedRequests}\n`
    + ['分组\t请求\t失败\t取消\t输入\t输出\t成本\t未定价\t估算', ...rows.map(row => fields.map(field => row[field]).join('\t'))].join('\n') + '\n' };
}
