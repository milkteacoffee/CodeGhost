import assert from 'node:assert/strict';
import { evaluateUsageBudget, parseUsageBudget } from '../api/usageBudget';
import { appendUsage, parseUsageLedger } from '../api/usageLedger';

const now = new Date(2026, 8, 22, 12).getTime();
const event = { providerId: 'fixture', model: 'model', probe: false, outcome: 'success' as const,
  durationMs: 0, usage: { inputTokens: 1000000, outputTokens: 0 } };
const price = { inputPerMillion: 2, outputPerMillion: 0 };
let ledger = appendUsage(parseUsageLedger(null), event, 'development', 'session', price, new Date(2026, 7, 31, 12).getTime());
ledger = appendUsage(ledger, event, 'planning', 'session', price, now - 86400000);
ledger = appendUsage(ledger, event, 'development', 'session', price, now);
ledger = appendUsage(ledger, event, 'generation', 'session', null, now);
const [daily, monthly] = evaluateUsageBudget({ daily: 2, monthly: 5 }, ledger, now);
assert.equal(daily.blocked, true, '达到阈值即阻断而不是超过后才阻断');
assert.equal(daily.spent, 2);
assert.equal(daily.unpriced, 1);
assert.equal(monthly.spent, 4, '自然月不包含上月');
assert.equal(monthly.near, true);
assert.equal(monthly.blocked, false);
assert.equal(evaluateUsageBudget({ daily: 0 }, parseUsageLedger(null), now)[0].blocked, true);
assert.equal(evaluateUsageBudget({}, ledger, now).some(row => row.blocked), false);
assert.equal(evaluateUsageBudget({ daily: 2 }, ledger, now + 86400000)[0].spent, 0);
assert.deepEqual(parseUsageBudget(null), {});
for (const raw of ['null', '[]', '{"daily":-1}', '{"monthly":"5"}', '{"daily":1e999}', '{"typo":1}']) {
  assert.throws(() => parseUsageBudget(raw));
}
console.log('预算：自然日/月、达到即阻断、零额度、80%告警、未知单价及损坏配置拒绝通过');
