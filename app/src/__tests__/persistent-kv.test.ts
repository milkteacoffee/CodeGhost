import assert from 'node:assert/strict';

const store = new Map<string, string>();
const disk = new Map<string, string>();
const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
const headerSecrets = new Map<string, string>();
let failKey = '';

(globalThis as { window?: unknown }).window = globalThis;
(globalThis as { Storage?: unknown }).Storage = function Storage() {};
Storage.prototype.getItem = function getItem(key: string) { return store.get(key) ?? null; };
Storage.prototype.setItem = function setItem(key: string, value: string) { store.set(key, value); };
Storage.prototype.removeItem = function removeItem(key: string) { store.delete(key); };
Storage.prototype.clear = function clear() { store.clear(); };
const localStorageMock = Object.create(Storage.prototype);
Object.defineProperties(localStorageMock, {
  key: { value: (index: number) => Array.from(store.keys())[index] ?? null },
  length: { get() { return store.size; } },
});
(globalThis as { localStorage?: unknown }).localStorage = localStorageMock;

(globalThis as { __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } }).__TAURI_INTERNALS__ = {
  invoke: async (cmd, args) => {
    calls.push({ cmd, args });
    const key = String(args?.key || '');
    if (cmd === 'persistent_kv_list') {
      return [...disk.entries()].map(([item, value]) => ({ key: item, value }));
    }
    if (cmd === 'persistent_kv_get') return disk.get(key) ?? null;
    if (cmd === 'persistent_kv_set') {
      if (key === failKey) throw new Error('disk full');
      disk.set(key, String(args?.value ?? ''));
      return;
    }
    if (cmd === 'persistent_kv_remove') {
      disk.delete(key);
      return;
    }
    if (cmd === 'persistent_kv_migrate_secrets') return 0;
    if (cmd === 'set_mcp_headers') { headerSecrets.set(String(args?.serverId), String(args?.headers)); return; }
    if (cmd === 'get_mcp_headers') return headerSecrets.get(String(args?.serverId));
    throw new Error(cmd);
  },
};

const { hydratePersistentKv, flushPersistentKv, persistentStorage, persistenceIssues, retryPersistentKv } = await import('../api/persistentKv');
disk.set('codeghost.sessions', '{"work":[{"id":"kept"}]}');
disk.set('ignored.other', 'no');
await hydratePersistentKv();
assert.equal(localStorage.getItem('codeghost.sessions'), '{"work":[{"id":"kept"}]}');
assert.equal(localStorage.getItem('ignored.other'), null);

store.delete('codeghost.sessions');
assert.equal(localStorage.getItem('codeghost.sessions'), '{"work":[{"id":"kept"}]}', 'WebView 被清空后仍从原生镜像读取');

localStorage.setItem('codeghost.prefs.v1', '{"themeMode":"dark"}');
localStorage.setItem('unrelated', 'skip');
await flushPersistentKv();
assert.equal(disk.get('codeghost.prefs.v1'), '{"themeMode":"dark"}');
assert.equal(disk.has('unrelated'), false);
assert.ok(calls.some(item => item.cmd === 'persistent_kv_set' && item.args?.key === 'codeghost.prefs.v1'));

localStorage.removeItem('codeghost.prefs.v1');
await flushPersistentKv();
assert.equal(disk.has('codeghost.prefs.v1'), false);
assert.equal(localStorage.getItem('codeghost.prefs.v1'), null);
console.log('原生存储桥：hydrate、WebView 清空后读取、应用键落盘与删除全部通过');

assert.equal(persistentStorage.getItem('codeghost.absent'), null);
store.set('codeghost.provider-config.v1', '{bad json');
assert.equal(persistentStorage.getItem('codeghost.provider-config.v1'), null);
assert(persistenceIssues().some(issue => issue.key === 'codeghost.provider-config.v1'));
assert.equal(store.get('codeghost.provider-config.v1'), '{bad json');
store.set('codeghost.provider-config.v1', '{"providers":{}}');
failKey = 'codeghost.provider-config.v1';
assert.equal(persistentStorage.getItem(failKey), '{"providers":{}}');
await assert.rejects(flushPersistentKv, /磁盘/);
assert.equal(store.get(failKey), '{"providers":{}}');
assert(!disk.has('codeghost.kv-migrated.provider-config.v1'));
failKey = '';
await retryPersistentKv();
assert.equal(disk.get('codeghost.kv-migrated.provider-config.v1'), 'done');
const count = calls.length;
assert.equal(persistentStorage.getItem('codeghost.provider-config.v1'), '{"providers":{}}');
await hydratePersistentKv(); await flushPersistentKv();
assert.equal(calls.length, count, '迁移幂等');
store.clear();
assert.equal(persistentStorage.getItem('codeghost.provider-config.v1'), '{"providers":{}}');
persistentStorage.setItem('codeghost.provider-config.v1', '{"providers":{"qwen":{}}}');
await flushPersistentKv();
assert.equal(calls.filter(call => call.cmd === 'persistent_kv_set' && call.args?.key === 'codeghost.provider-config.v1' && call.args.value === '{"providers":{"qwen":{}}}').length, 1, '显式写入不会被桥双写');
localStorage.setItem('codeghost.key.fixture', 'old-fixture-key');
await flushPersistentKv();
assert(!disk.has('codeghost.key.fixture'));
assert.throws(() => persistentStorage.setItem('codeghost.key.fixture', 'forbidden'));
console.log('PASS 缺失/损坏/写失败、重试、迁移标记、保留旧值、幂等、单次写盘及旧凭据不复制');
store.set('codeghost.agent-settings.v1', JSON.stringify({ mcpServers: [{ id: 'legacy', transport: 'http', headers: 'Authorization: fixture-legacy' }] }));
persistentStorage.getItem('codeghost.agent-settings.v1');
await flushPersistentKv();
assert.equal(headerSecrets.get('legacy'), 'Authorization: fixture-legacy');
assert(!disk.get('codeghost.agent-settings.v1')!.includes('fixture-legacy'));
assert(!store.get('codeghost.agent-settings.v1')!.includes('fixture-legacy'));
console.log('PASS 旧MCP请求头先写系统凭据并读回核验，随后清理普通存储');
