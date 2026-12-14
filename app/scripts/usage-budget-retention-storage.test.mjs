import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';
import { EVENT, PRICING, NOW, fullLedger } from './usage-budget-retention-fixture.mjs';

const disk = new Map();
const local = new Map();
const base = createPersistentKvFixture(async () => null, disk);
let conflict;
let conflicts = 0;
const invoke = async (command, args) => {
  if (command === 'persistent_kv_compare_exchange' && conflict) {
    disk.set(args.key, conflict);
    conflict = undefined;
    conflicts += 1;
  }
  return base(command, args);
};
Object.assign(globalThis, { localStorage: {
  getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value),
  removeItem: key => local.delete(key),
}, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const ledger = await import('../src/api/usageLedger.ts');
const kv = await import('../src/api/persistentKv.ts');
const budget = await import('../src/api/usageBudget.ts');

test('原生KV CAS冲突重放明细和淘汰费用，冻结请求与单价，不重扣也不丢费', async () => {
  kv.persistentStorage.setItem(ledger.USAGE_LEDGER_KEY, JSON.stringify(fullLedger()));
  await kv.flushPersistentKv();
  const remote = ledger.appendUsage(fullLedger(), { ...EVENT, model: 'remote' }, 'review', 'remote', PRICING, NOW);
  conflict = JSON.stringify(remote);
  const event = structuredClone(EVENT);
  const pricing = { ...PRICING };
  ledger.recordUsage(event, 'review', 'local', pricing, NOW);
  event.usage.inputTokens = 99_000_000;
  pricing.inputPerMillion = 99;
  await kv.flushPersistentKv();
  const stored = ledger.parseUsageLedger(disk.get(ledger.USAGE_LEDGER_KEY));
  assert.equal(conflicts, 1);
  assert.equal(stored.entries.length, ledger.MAX_USAGE_BUCKETS);
  assert.equal(stored.omittedRequests, 2);
  assert.equal(stored.budgetCarry.trackedRequests, 2);
  assert.equal(stored.entries.find(row => row.sessionIds[0] === 'local').cost, 0.25);
  assert.equal(stored.entries.find(row => row.sessionIds[0] === 'remote').cost, 0.25);
  assert.equal(budget.evaluateUsageBudget({ daily: 2 }, stored, NOW)[0].spent, 2.5);
  assert.deepEqual(ledger.readUsageLedger(), stored);
});

test('损坏压缩汇总保留原始bytes，不覆盖为新账本', async () => {
  const corrupt = JSON.stringify({ entries: [], expiredRequests: 0, omittedRequests: 1,
    budgetCarry: { days: [], trackedRequests: 0, unknownRequests: 0 } });
  kv.persistentStorage.setItem(ledger.USAGE_LEDGER_KEY, corrupt);
  await kv.flushPersistentKv();
  assert.throws(() => ledger.recordUsage(EVENT, 'chat', undefined, PRICING, NOW), /预算淘汰/);
  await kv.flushPersistentKv();
  assert.equal(disk.get(ledger.USAGE_LEDGER_KEY), corrupt);
});
