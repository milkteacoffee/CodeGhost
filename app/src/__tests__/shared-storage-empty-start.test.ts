import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

class LocalFixtureStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
  clear() { this.values.clear(); }
}
const disk = new Map<string, string>();
const rebased: Array<{ previous: string; merged: string }> = [];
const invoke = createPersistentKvFixture(async command => { throw Error('未授权调用：' + command); }, disk);
Object.assign(globalThis, { Storage: LocalFixtureStorage, localStorage: new LocalFixtureStorage(), window: {
  __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 }, addEventListener: () => {},
  dispatchEvent: (event: Event) => { if (event.type === 'codeghost:history-rebased') rebased.push((event as CustomEvent).detail); return true; },
} });
const kv = await import('../api/persistentKv');
await kv.hydratePersistentKv();

test('PC空历史启动后可接收插件首条会话，不再因缺少历史合并基线永远跳过', async () => {
  assert.equal(kv.persistentGetItem('codeghost.sessions'), null);
  const remote = JSON.stringify({ work: [{ id: 'plugin-first', title: '插件首条', workspaceKind: 'project', workspacePath: 'D:/fixture/project', messages: [] }] });
  disk.set('codeghost.sessions', remote);
  await kv.refreshSharedConversations();
  assert.equal(kv.persistentGetItem('codeghost.sessions'), remote);
  assert.equal(rebased.length, 1); assert.deepEqual(JSON.parse(rebased[0].previous), { work: [] });
  assert.equal(rebased[0].merged, remote); assert.equal(kv.persistenceIssues().length, 0);
  await kv.refreshSharedConversations(); assert.equal(rebased.length, 1);
});
