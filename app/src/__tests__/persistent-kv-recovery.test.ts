import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const values = new Map<string, string>();
class FixtureStorage {
  getItem(key: string) { return values.get(key) ?? null; }
  setItem(key: string, value: string) { values.set(key, value); }
  removeItem(key: string) { values.delete(key); }
  clear() { values.clear(); }
}
const disk = new Map<string, string>();
const blocked = new Map<string, string>();
const calls: Array<{ command: string; key: string; value: unknown }> = [];
const fixture = createPersistentKvFixture(async () => null, disk);
const invoke = async (command: string, args?: Record<string, unknown>) => {
  const key = String(args?.key ?? '');
  calls.push({ command, key, value: args?.value });
  if (blocked.has(key)) throw new Error(blocked.get(key));
  return fixture(command, args);
};
Object.assign(globalThis, { Storage: FixtureStorage, localStorage: new FixtureStorage(), window: {
  __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke },
  addEventListener() {}, dispatchEvent() { return true; },
} });
const kv = await import('../api/persistentKv');
await kv.hydratePersistentKv();
const settle = async () => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };
const issue = (key: string) => kv.persistenceIssues().find(item => item.key === key);

test('短暂占用自动恢复，flush 等待落盘，其他键继续保存，用户不见瞬时告警', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const key = 'codeghost.recovery-short';
  blocked.set(key, 'STORAGE_FILE_BUSY');
  kv.persistentSetItem(key, 'first');
  await settle();
  assert.equal(issue(key), undefined);
  kv.persistentSetItem('codeghost.recovery-other', 'independent');
  await kv.flushPersistentKv(['codeghost.recovery-other']);
  assert.equal(disk.get('codeghost.recovery-other'), 'independent');
  let done = false;
  const flush = kv.flushPersistentKv([key]).then(() => { done = true; });
  await settle();
  assert.equal(done, false);
  blocked.delete(key);
  context.mock.timers.tick(400);
  await flush;
  assert.equal(disk.get(key), 'first');
  assert.equal(issue(key), undefined);
});

test('等待时新编辑与删除优先，成功后不重放旧值', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const key = 'codeghost.recovery-latest';
  blocked.set(key, 'STORAGE_REPLACE_DENIED');
  kv.persistentSetItem(key, 'old');
  await settle();
  kv.persistentSetItem(key, 'new');
  await settle();
  blocked.delete(key);
  context.mock.timers.tick(400);
  await kv.flushPersistentKv([key]);
  assert.equal(disk.get(key), 'new');
  const count = calls.filter(call => call.key === key).length;
  context.mock.timers.tick(60_000);
  await settle();
  assert.equal(calls.filter(call => call.key === key).length, count);
  blocked.set(key, 'STORAGE_FILE_BUSY');
  kv.persistentSetItem(key, 'do-not-resurrect');
  await settle();
  kv.persistentRemoveItem(key);
  await settle();
  blocked.delete(key);
  context.mock.timers.tick(400);
  await kv.flushPersistentKv([key]);
  assert.equal(disk.has(key), false);
  assert.equal(kv.persistentGetItem(key), null);
});

test('持续占用有限重试后明确未保存，保留旧磁盘与新内存，手动重试可恢复', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const key = 'codeghost.recovery-exhausted';
  disk.set(key, 'durable');
  blocked.set(key, 'STORAGE_FILE_BUSY');
  kv.persistentSetItem(key, 'unsaved');
  await settle();
  for (const delay of [400, 1_000, 2_000, 4_000]) {
    assert.equal(issue(key), undefined);
    context.mock.timers.tick(delay);
    await settle();
  }
  await assert.rejects(kv.flushPersistentKv([key]), /未保存/);
  assert.equal(issue(key)?.code, 'busy');
  assert.match(issue(key)!.message, /尚未完成/);
  assert.equal(disk.get(key), 'durable');
  assert.equal(kv.persistentGetItem(key), 'unsaved');
  assert.equal(calls.filter(call => call.key === key && call.command === 'persistent_kv_set').length, 5);
  context.mock.timers.tick(60_000);
  await settle();
  assert.equal(calls.filter(call => call.key === key && call.command === 'persistent_kv_set').length, 5);
  blocked.delete(key);
  await kv.retryPersistentKv();
  assert.equal(disk.get(key), 'unsaved');
  assert.equal(issue(key), undefined);
});

test('原子配置恢复保留顺序，重新读取最新磁盘值，不重复应用已完成更新', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const key = 'codeghost.recovery-atomic';
  disk.set(key, '10');
  blocked.set(key, 'STORAGE_FILE_BUSY');
  kv.updatePersistentItem(key, raw => String(Number(raw) + 1));
  kv.updatePersistentItem(key, raw => String(Number(raw) + 2));
  await settle();
  disk.set(key, '20');
  blocked.delete(key);
  context.mock.timers.tick(400);
  await kv.flushPersistentKv([key]);
  assert.equal(disk.get(key), '23');
  assert.equal(issue(key), undefined);
  context.mock.timers.tick(60_000);
  await settle();
  assert.equal(disk.get(key), '23');
});

test('读取短暂占用自动恢复；持续失败告警按来源清除，不能假装保存成功', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const key = 'codeghost.recovery-read';
  blocked.set(key, 'STORAGE_FILE_BUSY');
  await assert.rejects(kv.readPersistentItem(key));
  assert.equal(issue(key), undefined);
  blocked.delete(key);
  context.mock.timers.tick(400);
  await settle();
  assert.equal(issue(key), undefined);
  blocked.set(key, 'STORAGE_FILE_BUSY');
  await assert.rejects(kv.readPersistentItem(key));
  for (const delay of [400, 1_000, 2_000, 4_000]) {
    context.mock.timers.tick(delay);
    await settle();
  }
  assert.equal(issue(key)?.code, 'busy');
  blocked.delete(key);
  await kv.retryPersistentKv();
  assert.equal(await kv.readPersistentItem(key), null);
  assert.equal(issue(key), undefined);
  blocked.set(key, 'disk full');
  kv.persistentSetItem(key, 'unsaved');
  await assert.rejects(kv.flushPersistentKv([key]));
  await assert.rejects(kv.readPersistentItem(key));
  blocked.delete(key);
  await kv.readPersistentItem(key);
  assert.ok(issue(key), '成功读取不能伪装成保存成功');
  await kv.retryPersistentKv();
  assert.equal(issue(key), undefined);
  blocked.set(key, 'STORAGE_FILE_BUSY');
  await assert.rejects(kv.readPersistentItem(key));
  for (const delay of [400, 1_000, 2_000, 4_000]) {
    context.mock.timers.tick(delay);
    await settle();
  }
  kv.reportPersistenceIssue(key, '另一来源的故障');
  blocked.delete(key);
  await kv.readPersistentItem(key);
  assert.equal(issue(key)?.message, '另一来源的故障');
  kv.resolvePersistenceIssue(key, '另一来源的故障');
});

test('真实权限和磁盘故障立即可见；直接 CAS 与预算动作不自动重放', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const key = 'codeghost.recovery-permission';
  blocked.set(key, 'permission denied');
  kv.persistentSetItem(key, 'unsaved');
  await assert.rejects(kv.flushPersistentKv([key]));
  assert.equal(issue(key)?.code, 'permission');
  context.mock.timers.tick(60_000);
  await settle();
  assert.equal(calls.filter(call => call.key === key && call.command === 'persistent_kv_set').length, 1);
  blocked.delete(key);
  await kv.retryPersistentKv();
  blocked.set(key, 'STORAGE_FILE_BUSY');
  await assert.rejects(kv.compareExchangePersistentItem(key, 'unsaved', 'action'));
  context.mock.timers.tick(60_000);
  await settle();
  assert.equal(calls.filter(call => call.key === key && call.command === 'persistent_kv_compare_exchange').length, 1);
  assert.equal(disk.get(key), 'unsaved');
  blocked.delete(key);
});
