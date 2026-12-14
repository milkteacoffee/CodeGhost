import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
const disk = new Map<string, string>();
const native = createPersistentKvFixture(async () => null, disk);
let collisions = 0;
let attempts = 0;
let failWrites = false;
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
}, window: { __TAURI__: { core: { invoke: async (command: string, args?: Record<string, unknown>) => {
  if (command === 'persistent_kv_compare_exchange') {
    attempts += 1;
    if (failWrites) throw new Error('disk unavailable');
    if (collisions > 0) {
      collisions -= 1;
      const current = JSON.stringify({ count: JSON.parse(disk.get(String(args?.key)) || '{"count":0}').count + 1 });
      disk.set(String(args?.key), current);
      return { swapped: false, currentValue: current };
    }
  }
  return native(command, args);
} } } } });
const kv = await import('../api/persistentKv');
const secondModule = '../api/persistentKv.ts?second-window';
const second = await import(secondModule) as typeof kv;
assert.notEqual(kv.updatePersistentItem, second.updatePersistentItem, '独立模块状态模拟两个窗口');
const key = 'codeghost.concurrency-test.v1';
const increment = (raw: string | null) => JSON.stringify({ count: JSON.parse(raw || '{"count":0}').count + 1 });
collisions = 2;
kv.updatePersistentItem(key, increment);
kv.updatePersistentItem(key, increment);
await kv.flushPersistentKv();
assert.equal(JSON.parse(disk.get(key)!).count, 4);
assert.equal(JSON.parse(kv.persistentGetItem(key)!).count, 4);
await second.readPersistentItem(key);
kv.updatePersistentItem(key, increment);
second.updatePersistentItem(key, increment);
await Promise.all([kv.flushPersistentKv(), second.flushPersistentKv()]);
assert.equal(JSON.parse(disk.get(key)!).count, 6, '两个旧快照更新均保留');
kv.updatePersistentItem(key, increment);
kv.persistentSetItem(key, '{"count":100}');
kv.updatePersistentItem(key, increment);
await kv.flushPersistentKv();
assert.equal(JSON.parse(disk.get(key)!).count, 101, '替换与原子更新保持调用顺序');
attempts = 0; collisions = 4;
kv.updatePersistentItem(key, increment);
await assert.rejects(kv.flushPersistentKv, /未保存/);
assert.equal(attempts, 4, '首次写入加最多三次冲突重试');
await kv.retryPersistentKv();
assert.equal(JSON.parse(disk.get(key)!).count, 106);
failWrites = true;
kv.updatePersistentItem(key, increment);
await assert.rejects(kv.flushPersistentKv, /未保存/);
assert.ok(kv.persistenceIssues().some(issue => issue.key === key));
failWrites = false;
await kv.retryPersistentKv();
assert.equal(JSON.parse(disk.get(key)!).count, 107);
const health = await import('../api/providerHealth');
health.failEndpoint('parallel', { kind: 'network', code: 503 });
health.failEndpoint('parallel', { kind: 'network', code: 503 });
await kv.flushPersistentKv();
assert.equal(health.getEndpointHealth('parallel').rev, 2);
assert.equal(health.getEndpointHealth('parallel').consecutiveFailures, 2);
health.succeedEndpoint('parallel', 12);
await kv.flushPersistentKv();
assert.equal(health.getEndpointHealth('parallel').rev, 3);
assert.equal(health.getEndpointHealth('parallel').consecutiveFailures, 0);
health.clearEndpointHealth('parallel');
await kv.flushPersistentKv();
assert.equal(health.getEndpointHealth('parallel').rev, 4, '重置不能倒退版本号');
const probes = await import('../api/providerProbe');
assert.equal(await probes.updateProbeLease('lease', 'first', 'acquire', 1000), true);
assert.equal(await probes.updateProbeLease('lease', 'second', 'acquire', 1001), false);
assert.equal(await probes.updateProbeLease('lease', 'second', 'release', 1002), false);
assert.equal(await probes.updateProbeLease('lease', 'first', 'renew', 10000), true);
assert.equal(await probes.updateProbeLease('lease', 'second', 'acquire', 16001), false);
assert.equal(await probes.updateProbeLease('lease', 'second', 'acquire', 25000), true);
assert.equal(await probes.updateProbeLease('lease', 'first', 'release', 25001), false);
assert.equal(await probes.updateProbeLease('lease', 'second', 'release', 25002), true);
let count = 0;
await Promise.all([probes.probeOnce('same', async () => ++count), probes.probeOnce('same', async () => ++count)]);
assert.equal(count, 1);
await probes.updateProbeLease('busy', 'other-window', 'acquire');
await assert.rejects(() => probes.probeOnce('busy', async () => ++count), probes.ProbeBusyError);
assert.equal(count, 1, '占用时不等待也不请求');
await assert.rejects(() => probes.probeOnce('failure', async () => { throw new Error('upstream'); }), /upstream/);
assert.equal(await probes.updateProbeLease('failure', 'next', 'acquire'), true);
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
let release: () => void = () => undefined;
let start: () => void = () => undefined;
const started = new Promise<void>(resolve => { start = resolve; });
const active = probes.probeOnce('long', async () => { start(); await new Promise<void>(resolve => { release = resolve; }); });
await started;
for (let tick = 0; tick < 4; tick += 1) {
  mock.timers.tick(5000);
  await kv.flushPersistentKv();
  await new Promise<void>(resolve => setImmediate(resolve));
}
assert.equal(await probes.updateProbeLease('long', 'racer', 'acquire'), false, '超过初始TTL的活跃探活持续续期');
release(); await active;
assert.equal(await probes.updateProbeLease('long', 'racer', 'acquire'), true);
mock.timers.reset();
const { installGlobals } = await import('../../scripts/headless-run.mjs');
const { runtime } = installGlobals(process.cwd(), false);
assert.deepEqual(await runtime.invoke('persistent_kv_compare_exchange', { key, expected: null, value: 'first' }), { swapped: true, currentValue: 'first' });
assert.deepEqual(await runtime.invoke('persistent_kv_compare_exchange', { key, expected: null, value: 'second' }), { swapped: false, currentValue: 'first' });
await assert.rejects(() => runtime.invoke('persistent_kv_set', { key: 'codeghost.key.secret', value: 'not-a-key' }), /无效/);
await assert.rejects(() => runtime.invoke('persistent_kv_set', { value: 'missing' }), /无效/);
console.log('PASS 整任务D 独立缓存竞争/CAS合并/版本/重试上限/失败恢复/租约所有权/过期/续期/无后台请求');
