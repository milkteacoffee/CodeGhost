import assert from 'node:assert/strict';
import { appendUsage, parseUsageLedger } from '../api/usageLedger';
import { summarizeUsage, usageLatency } from '../api/usageSummary';
const now = new Date(2026, 8, 22, 12).getTime();
const event = { providerId: 'one', model: 'same', probe: false, outcome: 'success' as const,
  durationMs: 0, usage: { inputTokens: 1000000, outputTokens: 0, estimated: true } };
let ledger = appendUsage(parseUsageLedger(null), event, 'development', 'first', { inputPerMillion: 2, outputPerMillion: 0 }, now);
ledger = appendUsage(ledger, { ...event, providerId: 'two' }, 'review', 'second', null, now);
// 明确零 Token、已知零单价的失败用于隔离失败计数；未知计费失败在下方独立验证。
ledger = appendUsage(ledger, { ...event, outcome: 'failure', usage: { inputTokens: 0, outputTokens: 0 } },
  'review', undefined, { inputPerMillion: 0, outputPerMillion: 0 }, now);
ledger = appendUsage(ledger, event, 'memory', 'first', null, now - 7 * 86400000);
const before = JSON.stringify(ledger);
for (const by of ['purpose', 'model', 'provider', 'session', 'day'] as const) {
  const summary = summarizeUsage(ledger, by, 7, now);
  assert.equal(summary.total.requests, 3);
  assert.equal(summary.total.cost, 2);
  assert.equal(summary.total.failures, 1);
  assert.equal(summary.total.unpricedRequests, 1);
  assert.equal(summary.total.estimatedRequests, 2);
  assert.equal(summary.rows.reduce((sum, row) => sum + row.requests, 0), 3);
}
assert.equal(summarizeUsage(ledger, 'model', 7, now).rows.length, 2, '同名模型在不同供应商下不混桶');
const sessions = summarizeUsage(ledger, 'session', 7, now).rows;
assert.equal(sessions.find(row => row.sessionId === 'first')?.cost, 2);
assert.equal(sessions.find(row => row.sessionId === 'second')?.cost, 0);
assert.equal(sessions.find(row => !row.sessionId)?.requests, 1);
assert.equal(summarizeUsage(ledger, 'day', 7, now).rows.length, 7, '无请求日期补零');
assert.equal(summarizeUsage(ledger, 'day', 8, now).total.requests, 4);
assert.equal(summarizeUsage(ledger, 'day', 7, now - 86400000).total.requests, 1, '不统计未来日期');
assert.equal(JSON.stringify(ledger), before);
const unknownFailure = appendUsage(parseUsageLedger(null), { ...event, outcome: 'failure', usage: undefined },
  'review', undefined, null, now);
const uncertain = summarizeUsage(unknownFailure, 'purpose', 7, now).total;
assert.equal(uncertain.failures, 1);
assert.equal(uncertain.unpricedRequests, 1, '无用量回执的失败不能当作免费');
assert.equal(uncertain.estimatedRequests, 1, '失败缺失回执必须披露估算');
for (const days of [0, 61, 1.5, NaN]) assert.throws(() => summarizeUsage(ledger, 'purpose', days, now));
console.log('用量汇总：五维度、会话归因、未定价/估算/失败、日期边界及补零通过');
const base = { providerId: 'one', model: 'same', day: '2026-09-22', requests: 3, failures: 0, switchedAway: 0, switchedTo: 0, latencySum: 300, latencySamples: 3 };
const latencyRows = [base, { ...base, day: '2026-09-21', latencySum: 900, latencySamples: 1 },
  { ...base, providerId: 'other', latencySum: 9000 }, { ...base, day: '2026-09-01', latencySum: 9000 }];
assert.deepEqual(usageLatency(latencyRows, 'one', 'same', 30, now), { averageMs: 300, samples: 4, availableDays: 14 });
assert.equal(usageLatency(latencyRows, 'one', 'missing', 7, now).averageMs, undefined);
assert.equal(usageLatency(latencyRows, 'one', undefined, 1, now).averageMs, 100);
console.log('延迟汇总：样本加权、供应商模型隔离、14天范围和无样本状态通过');
