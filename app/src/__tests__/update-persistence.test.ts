import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { legacyPromptHistoryKey, promptHistoryKey } from '../api/promptHistory';

const disk = new Map<string, string>();
const mirror = new Map<string, string>();
let failingKey = '';
let failures = 0;
const writes: string[] = [];
const rejectedKeys: string[] = [];
let beforeWrite: ((command: string, key: string) => void) | undefined;
const native = createPersistentKvFixture(async () => null, disk);
const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  if (['persistent_kv_get', 'persistent_kv_set', 'persistent_kv_remove', 'persistent_kv_compare_exchange'].includes(command)
    && (String(args.key).length > 160 || !/^codeghost\.[A-Za-z0-9._-]+$/.test(String(args.key)) || String(args.key).startsWith('codeghost.key.'))) {
    rejectedKeys.push(String(args.key)); throw Error('配置键包含非法字符');
  }
  if (['persistent_kv_set', 'persistent_kv_compare_exchange'].includes(command)) {
    if (args.key === failingKey) { failures++; throw Error('Access is denied. (os error 5)'); }
    beforeWrite?.(command, String(args.key));
    writes.push(String(args.key));
  }
  return native(command, args);
};
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => mirror.get(key) ?? null, setItem: (key: string, value: string) => mirror.set(key, value), removeItem: (key: string) => mirror.delete(key) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } },
});
const kv = await import('../api/persistentKv');
const { prepareUpdatePersistence } = await import('../api/updatePersistence');
const { createUpdateController } = await import('../api/appUpdate');
await kv.hydratePersistentKv();
const release = { version: '0.0.0.999', sha256: 'a'.repeat(64), published: true, channel: 'preview' as const, format: 'portable-exe' as const, signed: false as const,
  downloadUrl: 'https://modelghost.cn/downloads/CodeGhost.exe', releasedAt: '2026-11-06T00:00:00Z' };
let installs = 0;
let downloads = 0;
function controller() {
  return createUpdateController({
    check: async () => ({ currentVersion: '0.0.0.352', updateAvailable: true, config: { product: 'codeghost', release, docsUrl: '', changelogUrl: '', supportUrl: '', privacyUrl: '' } }),
    capability: async () => ({ supported: true, reason: '' }),
    download: async () => { downloads++; return { version: release.version, sha256: release.sha256, bytes: 100 }; },
    progress: async () => () => undefined, cancel: async () => undefined,
    beforeInstall: prepareUpdatePersistence, install: async () => { installs++; },
  });
}

test('先前原子写入失败后，安装会重试保存全部操作，保留会话且不重复成功操作', async () => {
  const key = 'codeghost.endpoint-stats.v1';
  disk.set(key, '0');
  failingKey = key;
  for (let index = 0; index < 3; index++) kv.updatePersistentItem(key, value => String(Number(value ?? 0) + 1));
  kv.persistentStorage.setItem('codeghost.sessions', '{"work":[{"id":"preserved"}]}');
  await assert.rejects(kv.flushPersistentKv, kv.PersistentKvFlushError);
  assert.equal(disk.get(key), '0');
  failingKey = '';
  const update = controller(); await update.check(); await update.download(); await update.install(false);
  assert.equal(update.getSnapshot().status, 'installing');
  assert.equal(disk.get(key), '3');
  assert.equal(writes.filter(value => value === key).length, 3);
  assert.equal(disk.get('codeghost.sessions'), '{"work":[{"id":"preserved"}]}');
  assert.equal(installs, 1); assert.equal(downloads, 1);
  assert.equal(kv.persistenceIssues().some(issue => issue.key === key), false);
});

test('持续拒绝访问时仅重试一轮，保留更新包和待保存数据；修复权限后原包重试安装', async () => {
  const key = 'codeghost.usage-budget.v1';
  failingKey = key;
  kv.persistentStorage.setItem(key, '{"limit":99}');
  await assert.rejects(kv.flushPersistentKv, kv.PersistentKvFlushError);
  const failedBefore = failures;
  const installedBefore = installs;
  const update = controller(); await update.check(); await update.download();
  const receipt = update.getSnapshot().receipt;
  await update.install(false);
  assert.equal(failures - failedBefore, 1);
  assert.equal(update.getSnapshot().status, 'ready');
  assert.equal(update.getSnapshot().receipt, receipt);
  assert.match(update.getSnapshot().error, /UPDATE_STORAGE_UNSAVED.*保留.*不会退出/);
  assert.equal(kv.persistentStorage.getItem(key), '{"limit":99}');
  assert.equal(installs, installedBefore);
  assert.equal(kv.persistenceIssues().some(issue => issue.key === key), true);
  failingKey = '';
  await update.install(false);
  assert.equal(installs, installedBefore + 1);
  assert.equal(disk.get(key), '{"limit":99}');
  assert.equal(downloads, 2);
});

test('普通写入失败同样恢复，已成功写入不会再写；更新并发确认仍只安装一次', async () => {
  const key = 'codeghost.prefs.v1';
  failingKey = key;
  kv.persistentStorage.setItem(key, '{"themeMode":"dark"}');
  await assert.rejects(kv.flushPersistentKv, kv.PersistentKvFlushError);
  failingKey = '';
  const before = installs;
  const update = controller(); await update.check(); await update.download();
  await Promise.all([update.install(false), update.install(false)]);
  assert.equal(installs, before + 1);
  assert.equal(disk.get(key), '{"themeMode":"dark"}');
  const count = writes.length;
  await prepareUpdatePersistence();
  assert.equal(writes.length, count);
});

test('旧版非法输入历史迁移到合法键并合并后才放行更新，不清空旧WebView副本', async () => {
  const workspace = 'D:/恢复/项目 #%', oldKey = legacyPromptHistoryKey(workspace), nextKey = promptHistoryKey(workspace);
  const previous = '["旧版未保存输入","重复"]';
  disk.set(nextKey, '["新版输入","重复"]');
  kv.persistentStorage.setItem(oldKey, previous);
  await assert.rejects(kv.flushPersistentKv, kv.PersistentKvFlushError);
  const rejected = rejectedKeys.length, before = installs;
  const update = controller(); await update.check(); await update.download(); await update.install(false);
  assert.equal(installs, before + 1); assert.equal(rejectedKeys.length, rejected);
  assert.equal(disk.get(nextKey), '["新版输入","重复","旧版未保存输入"]');
  assert.equal(mirror.get(oldKey), previous); assert.equal(disk.has(oldKey), false);
  assert.equal(kv.persistenceIssues().some(issue => issue.key === oldKey), false);
  await kv.flushPersistentKv();
});

test('迁移新键仍写入失败时不退出、不消费旧输入；写入恢复后使用同一下载包安装', async () => {
  const oldKey = legacyPromptHistoryKey(''), nextKey = promptHistoryKey(''), previous = '["待恢复的一条输入"]';
  kv.persistentStorage.setItem(oldKey, previous);
  await assert.rejects(kv.flushPersistentKv, kv.PersistentKvFlushError);
  failingKey = nextKey;
  const before = installs, update = controller(); await update.check(); await update.download();
  const receipt = update.getSnapshot().receipt;
  await update.install(false);
  assert.equal(installs, before); assert.equal(update.getSnapshot().status, 'ready');
  assert.equal(update.getSnapshot().receipt, receipt); assert.equal(mirror.get(oldKey), previous);
  assert.equal(kv.persistentStorage.getItem(oldKey), previous);
  failingKey = ''; await update.install(false);
  assert.equal(installs, before + 1); assert.equal(disk.get(nextKey), previous);
  assert.equal(mirror.get(oldKey), previous);
});

test('新版键也有待写入内容时先恢复新版，再合并旧输入，避免旧副本覆盖新记录', async () => {
  const workspace = 'D:/canonical-pending', oldKey = legacyPromptHistoryKey(workspace), nextKey = promptHistoryKey(workspace);
  failingKey = nextKey;
  kv.persistentStorage.setItem(nextKey, '["新版待保存"]');
  kv.persistentStorage.setItem(oldKey, '["旧版待保存"]');
  await assert.rejects(kv.flushPersistentKv, kv.PersistentKvFlushError);
  failingKey = '';
  const before = installs, update = controller(); await update.check(); await update.download(); await update.install(false);
  assert.equal(installs, before + 1);
  assert.equal(disk.get(nextKey), '["新版待保存","旧版待保存"]');
  assert.equal(mirror.get(oldKey), '["旧版待保存"]');
});

test('迁移期间旧输入发生变化时不消费新值，下次重试合并保存后才放行', async () => {
  const workspace = 'D:/race', oldKey = legacyPromptHistoryKey(workspace), nextKey = promptHistoryKey(workspace);
  kv.persistentStorage.setItem(oldKey, '["第一条"]');
  await assert.rejects(kv.flushPersistentKv, kv.PersistentKvFlushError);
  beforeWrite = (command, key) => {
    if (command !== 'persistent_kv_compare_exchange' || key !== nextKey) return;
    beforeWrite = undefined;
    kv.persistentStorage.setItem(oldKey, '["第二条","第一条"]');
  };
  const before = installs, update = controller(); await update.check(); await update.download();
  await update.install(false);
  assert.equal(installs, before); assert.equal(update.getSnapshot().status, 'ready');
  assert.equal(mirror.get(oldKey), '["第二条","第一条"]');
  await update.install(false);
  assert.equal(installs, before + 1);
  assert.deepEqual(new Set(JSON.parse(disk.get(nextKey)!)), new Set(['第一条', '第二条']));
  assert.equal(mirror.get(oldKey), '["第二条","第一条"]');
});

test('损坏的旧历史不能被默认空值吞掉，仍保留更新包和保存拦截', async () => {
  const oldKey = legacyPromptHistoryKey('D:/broken'), value = '{broken-history';
  kv.persistentStorage.removeItem(legacyPromptHistoryKey('D:/pending-delete'));
  kv.persistentStorage.setItem(oldKey, value);
  await assert.rejects(kv.flushPersistentKv, kv.PersistentKvFlushError);
  const before = installs, update = controller(); await update.check(); await update.download();
  const receipt = update.getSnapshot().receipt;
  await update.install(false);
  assert.equal(installs, before); assert.equal(update.getSnapshot().status, 'ready');
  assert.equal(update.getSnapshot().receipt, receipt); assert.equal(mirror.get(oldKey), value);
  assert.match(update.getSnapshot().error, /UPDATE_STORAGE_UNSAVED/);
  assert.equal(disk.has(promptHistoryKey('D:/broken')), false);
});
