import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendUsage, MAX_USAGE_BUCKETS, parseUsageLedger } from '../src/api/usageLedger.ts';
import { evaluateUsageBudget } from '../src/api/usageBudget.ts';

import { carryOmittedUsage, parseUsageBudgetCarry, MAX_BUDGET_CARRY_DAYS } from '../src/api/usageBudgetCarry.ts';
import { EVENT, PRICING, NOW, DAY_MS, fullLedger } from './usage-budget-retention-fixture.mjs';

test('容量淘汰不释放今天已花的预算', () => {
  const original = fullLedger();
  const ledger = appendUsage(original, EVENT, 'review', undefined, PRICING, NOW);
  const [daily, monthly] = evaluateUsageBudget({ daily: 2, monthly: 2 }, ledger, NOW);
  assert.equal(daily.spent, 2.25);
  assert.equal(monthly.spent, 2.25);
  assert.equal(daily.blocked, true);
  assert.equal(monthly.blocked, true);
  assert.equal(ledger.entries.length, MAX_USAGE_BUCKETS);
  assert.equal(ledger.omittedRequests, 1);
  assert.equal(original.entries.at(-1).cost, 2, '不修改输入账本');
});

test('淘汰的未知单价仍单列，不视为免费', () => {
  const ledger = appendUsage(fullLedger(NOW, true), EVENT, 'review', undefined, PRICING, NOW);
  const [daily] = evaluateUsageBudget({ daily: 1 }, ledger, NOW);
  assert.equal(daily.unpriced, 1);
  assert.equal(daily.spent, 0.25);
  assert.equal(daily.blocked, false, '未知价格不擅自新增全面禁用行为');
});

test('已压缩金额持久化重读后仍阻断预算', () => {
  const ledger = appendUsage(fullLedger(), EVENT, 'review', undefined, PRICING, NOW);
  const reloaded = parseUsageLedger(JSON.stringify(ledger));
  assert.equal(evaluateUsageBudget({ daily: 2 }, reloaded, NOW)[0].blocked, true);
  assert.deepEqual(reloaded, ledger);
});

test('昨天淘汰的费用只计本月，不重复计入今天', () => {
  const ledger = appendUsage(fullLedger(NOW - DAY_MS), EVENT, 'review', undefined, PRICING, NOW);
  const [daily, monthly] = evaluateUsageBudget({ daily: 1, monthly: 2 }, ledger, NOW);
  assert.equal(daily.spent, 0.25);
  assert.equal(daily.blocked, false);
  assert.equal(monthly.spent, 2.25);
  assert.equal(monthly.blocked, true);
});

test('预算未知的旧淘汰记录不能伪装成零', () => {
  const ledger = { entries: [], omittedRequests: 3, expiredRequests: 0 };
  const [daily] = evaluateUsageBudget({ daily: 1 }, ledger, NOW);
  assert.equal(daily.incomplete, true);
  assert.equal(daily.unavailable, true);
  assert.equal(evaluateUsageBudget({}, ledger, NOW)[0].unavailable, false);
});

test('从未淘汰的旧账本继续兼容并按原有金额判断', () => {
  const ledger = { entries: [], omittedRequests: 0, expiredRequests: 0 };
  assert.equal(evaluateUsageBudget({ daily: 1 }, ledger, NOW)[0].blocked, false);
  assert.equal(evaluateUsageBudget({ daily: 0 }, ledger, NOW)[0].blocked, true);
});

test('同日反复淘汰合并，不重复计算已在汇总的金额', () => {
  let ledger = fullLedger();
  for (let index = 0; index < 4; index += 1) {
    ledger = appendUsage(ledger, { ...EVENT, model: `new-${index}` }, 'review', undefined, PRICING, NOW);
  }
  assert.equal(ledger.budgetCarry.days.length, 1);
  assert.equal(ledger.budgetCarry.trackedRequests, 4);
  assert.equal(evaluateUsageBudget({ daily: 3 }, ledger, NOW)[0].spent, 3);
});

test('再次访问已淘汰的会话不重复旧费用', () => {
  const first = appendUsage(fullLedger(), EVENT, 'review', undefined, PRICING, NOW);
  const next = appendUsage(first, { ...EVENT, model: 'model-4095' }, 'development', undefined, PRICING, NOW);
  assert.equal(evaluateUsageBudget({ daily: 3 }, next, NOW)[0].spent, 2.5);
});

test('过期淘汰汇总清理到60天；上月和未来费用不混入本月', () => {
  const first = appendUsage(fullLedger(), EVENT, 'review', undefined, PRICING, NOW);
  const lastRetained = appendUsage(first, EVENT, 'chat', undefined, PRICING, NOW + 59 * DAY_MS);
  assert.equal(lastRetained.budgetCarry.days.length, 1);
  const expired = appendUsage(lastRetained, EVENT, 'chat', undefined, PRICING, NOW + 60 * DAY_MS);
  assert.equal(expired.budgetCarry.days.length, 0);
  assert.equal(lastRetained.budgetCarry.trackedRequests, 2, '第59天新增另一个桶也会淘汰一条明细');
  assert.equal(expired.budgetCarry.trackedRequests, lastRetained.budgetCarry.trackedRequests,
    '压缩明细过期不抹去已追踪总次数');
  assert.equal(evaluateUsageBudget({ monthly: 1 }, first, NOW - DAY_MS)[1].spent, 0);
  assert.equal(evaluateUsageBudget({ monthly: 1 }, first, new Date(2026, 10, 1).getTime())[1].spent, 0);
});

test('有旧缺失的新记账不恢复完整性，无限额及零额度语义保留', () => {
  const original = { entries: [], omittedRequests: 7, expiredRequests: 0 };
  const ledger = appendUsage(original, EVENT, 'review', undefined, PRICING, NOW);
  assert.equal(ledger.budgetCarry.unknownRequests, 7);
  assert.equal(ledger.budgetCarry.trackedRequests, 0);
  assert.equal(evaluateUsageBudget({ daily: 1 }, ledger, NOW)[0].unavailable, true);
  assert.equal(evaluateUsageBudget({ daily: 0 }, ledger, NOW)[0].blocked, true);
  assert.equal(evaluateUsageBudget({}, ledger, NOW)[0].unavailable, false);
});

test('压缩汇总不含任何供应商、模型、会话、prompt或可回查字段', () => {
  const ledger = appendUsage(fullLedger(), EVENT, 'review', undefined, PRICING, NOW);
  const injected = { ...ledger, budgetCarry: { ...ledger.budgetCarry, prompt: 'private-text',
    days: ledger.budgetCarry.days.map(row => ({ ...row, sessionId: 'private-text' })) } };
  const reloaded = parseUsageLedger(JSON.stringify(injected));
  assert.doesNotMatch(JSON.stringify(reloaded.budgetCarry), /private-text|sessionId|provider|model|prompt/);
});

const valid = { days: [{ day: '2026-10-29', requests: 1, cost: 2, unpricedRequests: 0 }],
  trackedRequests: 1, unknownRequests: 0 };
const invalidCarries = [null, {}, { ...valid, days: null }, { ...valid, trackedRequests: -1 },
  { ...valid, unknownRequests: '0' }, { ...valid, trackedRequests: Number.MAX_SAFE_INTEGER, unknownRequests: 1 },
  { ...valid, days: Array(MAX_BUDGET_CARRY_DAYS + 1).fill(valid.days[0]) },
  { ...valid, days: [null] }, { ...valid, days: [{ ...valid.days[0], day: 4 }] },
  { ...valid, days: [{ ...valid.days[0], day: '2026-02-30' }] },
  { ...valid, days: [{ ...valid.days[0], day: '2026-99-99' }] },
  { ...valid, days: [valid.days[0], valid.days[0]] },
  ...[0, -1, 0.5, 2].map(requests => ({ ...valid, days: [{ ...valid.days[0], requests }] })),
  ...[-1, 2, 0.5].map(unpricedRequests => ({ ...valid, days: [{ ...valid.days[0], unpricedRequests }] })),
  ...[-1, Infinity, '2'].map(cost => ({ ...valid, days: [{ ...valid.days[0], cost }] })),
];
for (const [index, value] of invalidCarries.entries()) {
  test(`损坏汇总${index + 1}拒绝，不能降级成空汇总`, () => {
    assert.throws(() => parseUsageBudgetCarry(value, 1));
  });
}

test('元数据的已追踪次数必须与淘汰总计一致', () => {
  assert.throws(() => parseUsageBudgetCarry(valid, 2));
  assert.equal(parseUsageBudgetCarry(undefined, 1), undefined);
  assert.throws(() => parseUsageLedger(JSON.stringify({ entries: [], expiredRequests: 0,
    omittedRequests: 1, budgetCarry: { ...valid, trackedRequests: 0 } })));
});

test('汇总聚合溢出拒绝，不修改旧汇总', () => {
  const original = structuredClone(valid);
  const excessive = { day: '2026-10-29', requests: 1, unpricedRequests: 0, cost: Number.MAX_VALUE };
  assert.throws(() => carryOmittedUsage({ previous: { ...valid, days: [{ ...valid.days[0], cost: Number.MAX_VALUE }] },
    omittedRequests: 1, omitted: [excessive], today: '2026-10-29' }));
  assert.deepEqual(valid, original);
  assert.throws(() => carryOmittedUsage({ previous: { ...valid, trackedRequests: Number.MAX_SAFE_INTEGER, days: [] },
    omittedRequests: Number.MAX_SAFE_INTEGER, omitted: [excessive], today: '2026-10-29' }));
});

test('同一自然月的60日汇总边界有界，时钟异常不静默丢弃', () => {
  const days = Array.from({ length: MAX_BUDGET_CARRY_DAYS }, (_, index) => ({
    day: new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10),
    requests: 1, unpricedRequests: 0, cost: 1,
  }));
  const previous = { days, trackedRequests: days.length, unknownRequests: 0 };
  assert.throws(() => carryOmittedUsage({ previous, omittedRequests: days.length, today: '2026-10-01',
    omitted: [{ day: '2026-12-31', requests: 1, unpricedRequests: 0, cost: 1 }] }));
  const result = carryOmittedUsage({ previous, omittedRequests: days.length, today: '2026-12-31',
    omitted: [{ day: '2026-10-01', requests: 1, unpricedRequests: 0, cost: 1 }] });
  assert.ok(result.days.every(row => row.day >= '2026-11-02'));
});
