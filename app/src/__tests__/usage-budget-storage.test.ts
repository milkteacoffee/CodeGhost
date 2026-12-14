import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';
const disk = new Map<string, string>();
const local = new Map<string, string>();
const base = createPersistentKvFixture(async () => null, disk);
let conflict = true;
let fail = false;
const invoke = async (command: string, args?: Record<string, unknown>) => {
  if (command === 'persistent_kv_compare_exchange') {
    if (fail) throw Error('fixture disk unavailable');
    if (conflict) { disk.set(String(args?.key), '{"task":23}'); conflict = false; }
  }
  return base(command, args);
};
Object.assign(globalThis, { localStorage: { getItem: (key: string) => local.get(key) ?? null,
  setItem: (key: string, value: string) => local.set(key, value), removeItem: (key: string) => local.delete(key) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const { saveGlobalUsageBudget, USAGE_BUDGET_KEY } = await import('../api/usageBudget');
await saveGlobalUsageBudget(' 2.50 ', '10');
assert.deepEqual(JSON.parse(disk.get(USAGE_BUDGET_KEY)!), { task: 23, daily: 2.5, monthly: 10 });
await saveGlobalUsageBudget('', '0');
assert.deepEqual(JSON.parse(disk.get(USAGE_BUDGET_KEY)!), { task: 23, monthly: 0 });
await saveGlobalUsageBudget('', '', '0');
assert.deepEqual(JSON.parse(disk.get(USAGE_BUDGET_KEY)!), { task: 0 });
await saveGlobalUsageBudget('', '', '');
assert.deepEqual(JSON.parse(disk.get(USAGE_BUDGET_KEY)!), {});
const before = disk.get(USAGE_BUDGET_KEY);
for (const text of ['-1', '1e9', 'NaN', 'Infinity', '1,000', '9'.repeat(400)]) {
  await assert.rejects(() => saveGlobalUsageBudget(text, '1'));
  assert.equal(disk.get(USAGE_BUDGET_KEY), before);
}
fail = true;
await assert.rejects(() => saveGlobalUsageBudget('3', '4'), /未保存/);
assert.equal(disk.get(USAGE_BUDGET_KEY), before, '失败不宣称已持久化');
console.log('预算保存：CAS 保留并发任务额度、留空/零、非法金额不写入、落盘失败返回失败通过');
