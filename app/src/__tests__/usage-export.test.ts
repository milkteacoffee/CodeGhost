import assert from 'node:assert/strict';
import { appendUsage, parseUsageLedger } from '../api/usageLedger';
import { buildUsageReport, exportUsage } from '../api/usageExport';
const now = Date.now();
let ledger = appendUsage(parseUsageLedger(null), { providerId: 'secret-provider', model: '=HYPERLINK(secret)',
  outcome: 'success', probe: false, durationMs: 0, usage: { inputTokens: 10, outputTokens: 2 } }, 'chat', 'secret-session', null, now);
ledger = { ...ledger, ...{ prompt: 'private-prompt' }, entries: ledger.entries.map(row => ({ ...row, title: 'private-title' })) };
for (const format of ['json', 'csv'] as const) {
  const output = exportUsage(ledger, format, 7, now);
  for (const secret of ['secret', 'HYPERLINK', 'private-prompt', 'private-title']) assert.ok(!output.includes(secret));
}
const report = buildUsageReport(ledger, 7, now);
assert.equal(report.rows[0].provider, 1);
assert.equal(report.rows[0].model, 1);
assert.equal(report.rows[0].session, 1);
assert.equal(report.rows[0].unpricedRequests, 1);
assert.equal(buildUsageReport(ledger, 7, now + 8 * 86400000).rows.length, 0);
assert.throws(() => buildUsageReport(ledger, 61));
const csv = exportUsage({ ...ledger, expiredRequests: 8, omittedRequests: 3 }, 'csv', 7, now + 8 * 86400000).trim().split('\r\n').map(line => line.split(','));
assert.equal(csv.length, 2, '空范围仍输出元数据行');
assert.equal(csv[1].length, csv[0].length, 'CSV 每行列数一致');
assert.equal(csv[1][0], 'summary');
assert.equal(csv[1][csv[0].indexOf('expiredRequests')], '8');
assert.equal(csv[1][csv[0].indexOf('omittedRequests')], '3');
assert.equal(csv[1][csv[0].indexOf('requests')], '', '元数据不是请求');
console.log('用量导出：匿名编号、敏感字段排除、CSV公式隔离与日期过滤通过');
