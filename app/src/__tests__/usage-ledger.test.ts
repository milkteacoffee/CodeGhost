import assert from 'node:assert/strict';
import { appendUsage, parseUsageLedger, MAX_USAGE_BUCKETS, USAGE_PURPOSES, type UsageLedger } from '../api/usageLedger';
let ledger: UsageLedger = { entries: [], expiredRequests: 0, omittedRequests: 0 };
const now = new Date(2026, 8, 22).getTime();
const event = { providerId: 'actual', model: 'cheap', probe: false, outcome: 'success' as const,
  durationMs: 1, usage: { inputTokens: 1000000, outputTokens: 2, estimated: true } };
for (const purpose of USAGE_PURPOSES) ledger = appendUsage(ledger, event, purpose, 'one', null, now);
assert.equal(ledger.entries.length, 12);
assert.ok(ledger.entries.some(row => row.purpose === 'enhancement'));
assert.ok(ledger.entries.some(row => row.purpose === 'companion'));
assert.ok(ledger.entries.some(row => row.purpose === 'cache'));
assert.ok(ledger.entries.every(row => row.unpricedRequests === 1 && row.estimatedRequests === 1));
ledger = appendUsage(ledger, event, 'development', 'two', { inputPerMillion: 2, outputPerMillion: 0 }, now);
assert.equal(ledger.entries[0].cost, 2);
ledger = appendUsage(ledger, { ...event, outcome: 'failure' }, 'development', 'two', null, now);
assert.equal(ledger.entries[0].cost, 2);
assert.equal(ledger.entries[0].failures, 1);
assert.equal(ledger.entries[0].requests, 2);
assert.equal(ledger.entries[0].unpricedRequests, 1, '失败请求带用量但无价格，应计未定价，不视为免费');
assert.equal(ledger.entries[0].inputTokens, 2000000, '成功与失败的已知输入用量均须保留');
ledger = appendUsage(ledger, event, 'chat', undefined, null, now + 61 * 86400000);
assert.equal(ledger.entries.length, 1);
assert.equal(ledger.expiredRequests, 14);
console.log('用量归集：十二类用途含独立精灵陪伴与显式缓存存储、会话成本隔离、失败已知用量保留与未知价格待对账、过期清理通过');
assert.deepEqual(parseUsageLedger(JSON.stringify(ledger)), ledger);
for (const patch of [{ day: '2026-02-30' }, { requests: -1 }, { cost: -1 },
  { failures: 3 }, { sessionIds: ['one', 'two'] }, { purpose: 'unknown' }]) {
  assert.throws(() => parseUsageLedger(JSON.stringify({ ...ledger, entries: [{ ...ledger.entries[0], ...patch }] })));
}
assert.throws(() => parseUsageLedger('{broken'));
assert.throws(() => parseUsageLedger(JSON.stringify({ ...ledger, entries: [ledger.entries[0], ledger.entries[0]] })));
const extra = parseUsageLedger(JSON.stringify({ ...ledger, prompt: 'secret', entries: [{ ...ledger.entries[0], prompt: 'secret' }] }));
assert.ok(!JSON.stringify(extra).includes('secret'));
console.log('用量读取：损坏拒绝、日期/计数/重复桶校验及白名单字段通过');
const full: UsageLedger = { entries: Array.from({ length: MAX_USAGE_BUCKETS }, (_, index) =>
  ({ ...ledger.entries[0], model: `m-${index}`, sessionIds: [] })), expiredRequests: 0, omittedRequests: 0 };
const bounded = appendUsage(full, event, 'review', undefined, null, now + 61 * 86400000);
assert.equal(bounded.entries.length, MAX_USAGE_BUCKETS);
assert.equal(bounded.omittedRequests, 1);
assert.equal(full.entries.length, MAX_USAGE_BUCKETS, '归集不修改输入');
assert.throws(() => appendUsage({ ...full, omittedRequests: Number.MAX_SAFE_INTEGER }, event,
  'review', undefined, null, now + 61 * 86400000), /安全范围/);
console.log('用量容量：4096 桶上限、省略计数与溢出拒绝通过');
