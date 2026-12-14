import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';

const disk = new Map<string, string>();
const local = new Map<string, string>();
const requestedKeys: string[] = [];
const invoke = async (command: string, args: Record<string, any> = {}) => {
  const key = args.key as string | undefined;
  if (key) {
    requestedKeys.push(key);
    if (key.length > 160) throw new Error('存储键无效');
  }
  if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
  if (command === 'persistent_kv_get') return disk.get(key!) ?? null;
  if (command === 'persistent_kv_set') { disk.set(key!, args.value); return; }
  if (command === 'persistent_kv_remove') { disk.delete(key!); return; }
  if (command === 'persistent_kv_migrate_secrets') return 0;
  throw new Error('Unexpected command: ' + command);
};
Object.assign(globalThis, { localStorage: { getItem: (key: string) => local.get(key) ?? null,
  setItem: (key: string, value: string) => local.set(key, value), removeItem: (key: string) => local.delete(key) },
  window: Object.assign(new EventTarget(), { __TAURI_INTERNALS__: { invoke } }) });
const { persistentStorage, flushPersistentKv, hydratePersistentKv } = await import('../api/persistentKv');
const key = 'codeghost.continuation.' + 'a'.repeat(64) + '.history.' + 'b'.repeat(64);
const { persistentMigrationMarker } = await import('../api/persistentKvKey');

test('迁移标记保留短键布局，最长合法键使用完整SHA256且不与短键标记冲突', () => {
  assert.equal(persistentMigrationMarker('codeghost.prefs.v1'), 'codeghost.kv-migrated.prefs.v1');
  const lastLegacyLength = 160 - ('codeghost.kv-migrated.'.length - 'codeghost.'.length);
  for (const length of [lastLegacyLength, lastLegacyLength + 1, 160]) {
    const input = 'codeghost.' + 'x'.repeat(length - 10);
    const marker = persistentMigrationMarker(input);
    assert.ok(marker.length <= 160);
    if (length === lastLegacyLength) assert.equal(marker.length, 160);
    else assert.equal(marker, 'codeghost.kv-migrated-sha256.' + createHash('sha256').update(input).digest('hex'));
  }
  assert.notEqual(persistentMigrationMarker(key), persistentMigrationMarker('codeghost.sha256.' + createHash('sha256').update(key).digest('hex')));
});

test('合法160字符检查点键保存和删除都写入有界迁移标记，重载不复活旧值', async () => {
  assert.equal(key.length, 160);
  persistentStorage.setItem(key, 'checkpoint');
  await flushPersistentKv();
  assert.equal(disk.get(key), 'checkpoint');
  const marker = 'codeghost.kv-migrated-sha256.' + createHash('sha256').update(key).digest('hex');
  assert.equal(disk.get(marker), 'done');
  persistentStorage.removeItem(key);
  await flushPersistentKv();
  assert.equal(disk.has(key), false);
  assert.equal(disk.get(marker), 'removed');
  local.set(key, 'stale-checkpoint');
  await hydratePersistentKv();
  assert.equal(persistentStorage.getItem(key), null);
  assert.ok(requestedKeys.every(key => key.length <= 160));
});
