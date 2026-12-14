import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';
const disk = new Map<string, string>();
const local = new Map<string, string>();
const base = createPersistentKvFixture(async () => null, disk);
let conflictingValue: string | undefined;
let conflicts = 0;
const invoke = async (command: string, args?: Record<string, unknown>) => {
  if (command === 'persistent_kv_compare_exchange' && conflictingValue !== undefined) {
    disk.set(String(args?.key), conflictingValue);
    conflictingValue = undefined;
    conflicts++;
  }
  return base(command, args);
};
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => local.get(key) ?? null,
  setItem: (key: string, value: string) => { local.set(key, value); },
  removeItem: (key: string) => { local.delete(key); },
}, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const { recordUsage, parseUsageLedger, appendUsage, USAGE_LEDGER_KEY } = await import('../api/usageLedger');
const { flushPersistentKv, persistentStorage } = await import('../api/persistentKv');
const now = new Date(2026, 8, 22).getTime();
const event = { providerId: 'actual', model: 'model', probe: false, outcome: 'success' as const,
  durationMs: 1, usage: { inputTokens: 1000000, outputTokens: 0 } };
conflictingValue = JSON.stringify(appendUsage(parseUsageLedger(null), event, 'review', 'other', null, now));
const prices = { inputPerMillion: 2, outputPerMillion: 0 };
recordUsage(event, 'development', 'mine', prices, now);
event.usage.inputTokens = 999;
prices.inputPerMillion = 999;
await flushPersistentKv();
assert.equal(conflicts, 1);
const saved = parseUsageLedger(disk.get(USAGE_LEDGER_KEY)!);
assert.equal(saved.entries.length, 2);
assert.equal(saved.entries.reduce((sum, row) => sum + row.requests, 0), 2);
assert.equal(saved.entries.find(row => row.sessionIds[0] === 'mine')?.cost, 2, 'CAS 重放使用冻结请求和价格');
persistentStorage.setItem(USAGE_LEDGER_KEY, '{broken');
await flushPersistentKv();
assert.throws(() => recordUsage(event, 'chat', undefined, null, now));
await flushPersistentKv();
assert.equal(disk.get(USAGE_LEDGER_KEY), '{broken', '损坏账本不可被新记录静默覆盖');
console.log('用量存储：模拟原生 CAS 冲突合并、冻结快照、损坏原文保留通过');
const { accountRequestUsage } = await import('../api/usageAccounting');
const { persistenceIssues, subscribePersistence } = await import('../api/persistentKv');
let notified = false;
const unsubscribe = subscribePersistence(() => { notified = true; });
assert.doesNotThrow(() => accountRequestUsage(event, 'chat', 'failed-accounting'));
unsubscribe();
assert.equal(notified, true, '记账失败通知现有存储告警界面');
assert.match(persistenceIssues().find(issue => issue.key === USAGE_LEDGER_KEY)?.message ?? '', /统计可能不完整/);
await flushPersistentKv();
assert.equal(disk.get(USAGE_LEDGER_KEY), '{broken', '告警不得覆盖损坏原文');
console.log('用量记账失败：不中断模型结果、可见告警、原账本保留通过');
