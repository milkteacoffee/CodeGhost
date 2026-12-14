import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const values = new Map<string, string>();
class FixtureStorage {
  getItem(key: string) { return values.get(key) ?? null; }
  setItem(key: string, value: string) { values.set(key, value); }
  removeItem(key: string) { values.delete(key); }
  clear() { values.clear(); }
}
const events = new Map<string, () => void>();
let browserLockQueue = Promise.resolve();
const browserLockNames: string[] = [];
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: {
  request: (name: string, callback: () => unknown) => {
    browserLockNames.push(name);
    const result = browserLockQueue.then(callback);
    browserLockQueue = result.then(() => undefined, () => undefined);
    return result;
  },
} } });
Object.assign(globalThis, { Storage: FixtureStorage, localStorage: new FixtureStorage(), window: {
  addEventListener: (event: string, listener: () => void) => events.set(event, listener),
  dispatchEvent: () => true,
} });
const kv = await import('../api/persistentKv');
const key = 'codeghost.atomic-fixture.v1';
assert.equal(await kv.readPersistentItem(key), null);
assert.deepEqual(await kv.compareExchangePersistentItem(key, null, 'first'), { swapped: true, currentValue: 'first' });
assert.equal((await kv.compareExchangePersistentItem(key, null, 'stale')).swapped, false);
assert.equal((await kv.compareExchangePersistentItem(key, 'first', null)).swapped, true);
const browserRaceKey = 'codeghost.browser-cas-fixture.v1';
const browserRace = await Promise.all([
  kv.compareExchangePersistentItem(browserRaceKey, null, 'tab-a'),
  kv.compareExchangePersistentItem(browserRaceKey, null, 'tab-b'),
]);
assert.equal(browserRace.filter(result => result.swapped).length, 1, 'Web Locks serialize browser CAS across cooperating tabs');
assert(browserLockNames.includes(`codeghost-persistent-kv:${browserRaceKey}`));
kv.updatePersistentItem(key, () => 'remove-me');
kv.updatePersistentItem(key, () => null);
const unsubscribe = kv.subscribePersistence(() => { throw new Error('observer'); });
assert.throws(() => kv.compareExchangePersistentItem('codeghost.key.invalid', null, 'never'));
assert.throws(() => kv.compareExchangePersistentItem('codeghost.endpoint-health.v1', null, 'invalid-json'));
unsubscribe();
const disk = new Map<string, string>();
const native = createPersistentKvFixture(async () => null, disk);
const callbacks = new Map<number, (event: { payload: string }) => void>();
let handler = 0;
let failList = true;
let failGet = false;
let failConfigWrite = false;
let conflicts = 0;
const invoke = async (command: string, args?: Record<string, unknown>) => {
  if (command === 'persistent_kv_list' && failList) throw new Error('disk inaccessible');
  if (command === 'persistent_kv_get' && failGet) throw new Error('read failed');
  if (command === 'persistent_kv_compare_exchange' && args?.key === 'codeghost.provider-config.v1' && failConfigWrite) throw new Error('synthetic config disk failure');
  if (command === 'plugin:event|listen') { handler = Number(args?.handler); return 1; }
  if (command === 'persistent_kv_compare_exchange' && conflicts > 0) {
    conflicts -= 1;
    const currentValue = String(Number(disk.get(key) ?? 0) + 1);
    disk.set(key, currentValue);
    return { swapped: false, currentValue };
  }
  return native(command, args);
};
Object.assign(window, { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke,
  transformCallback: (callback: (event: { payload: string }) => void) => { const id = callbacks.size + 1; callbacks.set(id, callback); return id; },
} });
await kv.hydratePersistentKv();
kv.updatePersistentItem(key, () => '1');
await assert.rejects(kv.flushPersistentKv, /未保存/);
await assert.rejects(() => kv.compareExchangePersistentItem(key, null, 'bad'), /不可用/);
await assert.rejects(() => kv.readPersistentItem(key), /不可用/);
failList = false;
await kv.retryPersistentKv();
assert.equal(disk.get(key), '1');
conflicts = 4;
kv.updatePersistentItem(key, raw => String(Number(raw) + 1));
await assert.rejects(kv.flushPersistentKv, /未保存/);
await kv.retryPersistentKv();
assert.equal(disk.get(key), '6');
const configKey = 'codeghost.provider-config.v1';
failConfigWrite = true;
kv.updatePersistentItem(configKey, () => JSON.stringify({ providers: { fixture: { displayName: 'first' } } }));
await assert.rejects(kv.flushPersistentKv, /未保存/);
kv.updatePersistentItem(configKey, () => JSON.stringify({ providers: { fixture: { displayName: 'still-failed' } } }));
await assert.rejects(kv.flushPersistentKv, /未保存/);
assert.equal(disk.has(configKey), false, '故障未恢复时不能假报保存');
failConfigWrite = false;
kv.updatePersistentItem(configKey, current => {
  const next = JSON.parse(current ?? '{}'); next.providers.fixture.displayName = 'recovered'; return JSON.stringify(next);
});
await kv.flushPersistentKv();
assert.equal(JSON.parse(disk.get(configKey)!).providers.fixture.displayName, 'recovered', '显式重试配置写入会依次恢复失败队首和最新稿');
assert.equal(kv.persistenceIssues().some(issue => issue.key === configKey), false);
kv.updatePersistentItem(key, () => 'pending');
kv.persistentRemoveItem(key);
await kv.flushPersistentKv();
assert.equal(disk.has(key), false);
localStorage.clear();
localStorage.setItem('non-app', 'value');
assert.equal(localStorage.getItem('non-app'), 'value');
localStorage.removeItem('non-app');
for (let turn = 0; turn < 10 && !handler; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
assert.ok(handler, '跨窗口事件真实接入Tauri事件适配层');
const statsKey = 'codeghost.endpoint-stats.v1';
disk.set(statsKey, '[]');
callbacks.get(handler)!({ payload: statsKey });
await kv.flushPersistentKv();
assert.equal(kv.persistentGetItem(statsKey), '[]');
failGet = true;
callbacks.get(handler)!({ payload: statsKey });
await new Promise<void>(resolve => setImmediate(resolve));
assert.ok(kv.persistenceIssues().some(issue => issue.key === statsKey));
failGet = false;
const revision = await import('../api/historyRevision');
const base = JSON.stringify({ work: [{ id: 'external-session', title: '旧名称', messages: [] }] });
await kv.compareExchangePersistentItem('codeghost.sessions', disk.get('codeghost.sessions') ?? null, base);
revision.rememberHistoryRevision(JSON.parse(base));
disk.set('codeghost.sessions', JSON.stringify({ work: [{ id: 'external-session', title: '来自插件的新名称', messages: [] }] }));
disk.set('codeghost.provider-config.v1', '{"providers":{"fixture":{"models":["new-model"]}}}');
disk.set('codeghost.prefs.v1', '{"providerId":"fixture","model":"new-model"}');
Object.assign(globalThis, { CustomEvent: class { constructor(public type: string, public options?: unknown) {} } });
await kv.syncExternalPersistentItems();
assert.match(kv.persistentGetItem('codeghost.sessions')!, /来自插件的新名称/);
assert.match(kv.persistentGetItem('codeghost.provider-config.v1')!, /new-model/);
await kv.syncExternalPersistentItems();
failGet = true;
disk.set('codeghost.sessions', JSON.stringify({ work: [{ id: 'external-session', title: '读取恢复后的名称', messages: [] }] }));
await kv.syncExternalPersistentItems();
assert.ok(kv.persistenceIssues().some(issue => issue.key === 'codeghost.sessions'));
assert.match(kv.persistentGetItem('codeghost.sessions')!, /来自插件的新名称/);
failGet = false;
await kv.syncExternalPersistentItems();
assert.match(kv.persistentGetItem('codeghost.sessions')!, /读取恢复后的名称/);
assert.ok(!kv.persistenceIssues().some(issue => issue.key === 'codeghost.sessions'));
events.get('pagehide')!();
await kv.flushPersistentKv();
console.log('PASS 原子存储浏览器兼容/读取失败保护/冲突重试/删除排序/跨窗口事件/卸载收尾');
