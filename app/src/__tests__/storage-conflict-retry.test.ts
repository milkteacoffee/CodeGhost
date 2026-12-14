import assert from 'node:assert/strict';
import { rememberHistoryRevision } from '../api/historyRevision';
const values = new Map<string, string>();
class FixtureStorage {
  getItem(k: string) { return values.get(k) ?? null; }
  setItem(k: string, v: string) { values.set(k, v); }
  removeItem(k: string) { values.delete(k); }
  clear() { values.clear(); }
}
const key = 'codeghost.sessions';
const row = (id: string, text = 'base') => ({ id, title: text, messages: [{ t: 'user', text }] });
let revision = 'a'.repeat(64), writes = 0;
let disk = JSON.stringify({ work: [row('a'), row('b')], historyStore: { revision } });
const invoke = async (command: string, args?: Record<string, unknown>) => {
  if (command === 'persistent_kv_list') return [{ key, value: disk }];
  if (command === 'persistent_kv_get') return disk;
  if (command === 'persistent_kv_set' && args?.key === key) {
    writes++; const incoming = JSON.parse(String(args.value));
    if (incoming.historyStore?.revision !== revision) throw new Error('STORAGE_CONFLICT: fixture');
    revision = 'c'.repeat(64); incoming.historyStore = { revision }; disk = JSON.stringify(incoming);
    return { historyStore: { revision } };
  }
  return null;
};
Object.assign(globalThis, { Storage: FixtureStorage, localStorage: new FixtureStorage(), window: {
  __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
} });
const kv = await import('../api/persistentKv');
await kv.hydratePersistentKv(); rememberHistoryRevision(JSON.parse(disk));
revision = 'b'.repeat(64); disk = JSON.stringify({ work: [row('a'), row('b', 'remote')], historyStore: { revision } });
kv.persistentSetItem(key, JSON.stringify({ work: [row('a', 'local'), row('b')] }));
await assert.rejects(kv.flushPersistentKv, /未保存/);
assert.equal(kv.persistenceIssues().find(issue => issue.key === key)?.code, 'conflict');
await kv.retryPersistentKv();
assert.equal(writes, 2, '重试读取新版本，非原样重发旧revision');
assert.deepEqual(JSON.parse(disk).work.map((r: { title: string }) => r.title), ['local', 'remote']);
assert.equal(kv.persistenceIssues().length, 0);
const base = JSON.parse(disk); rememberHistoryRevision(base);
revision = 'd'.repeat(64); disk = JSON.stringify({ work: [row('a', 'remote-overlap'), row('b', 'remote')], historyStore: { revision } });
kv.persistentSetItem(key, JSON.stringify({ work: [row('a', 'local-overlap'), row('b', 'remote')] }));
await assert.rejects(kv.flushPersistentKv);
await assert.rejects(kv.retryPersistentKv);
assert.equal(kv.persistenceIssues()[0].code, 'history_conflict');
assert.equal(kv.persistenceIssues()[0].retryable, false);
assert.equal(writes, 3, '同会话双写不绕过CAS或覆盖磁盘');
assert.ok(disk.includes('remote-overlap')); assert.ok(kv.persistentGetItem(key)?.includes('local-overlap'));
await assert.rejects(kv.retryPersistentKv); assert.equal(writes, 3, '不可自动恢复时停止无效重试');
console.log('PASS 历史版本冲突安全刷新与不同会话合并，同会话冲突保留两侧、停止无效重试');
