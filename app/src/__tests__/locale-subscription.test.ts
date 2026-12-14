import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

test('语言增强只通知实际配置变化，不随侧栏落盘重绘；失败及退订不误通知', async () => {
  const disk = new Map<string, string>();
  const events = new Map<string, (event: { key: string | null }) => void>();
  const invoke = createPersistentKvFixture(async () => null, disk);
  Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } },
    addEventListener: (name: string, callback: (event: { key: string | null }) => void) => events.set(name, callback),
    removeEventListener: (name: string) => events.delete(name) } });
  const locale = await import('../api/localeEnhancementStore');
  const { persistentStorage, flushPersistentKv, reportPersistenceIssue } = await import('../api/persistentKv');
  let notifications = 0;
  const unsubscribe = locale.subscribeLocaleEnhancementConfig(() => { notifications += 1; });
  persistentStorage.setItem('codeghost.leftWidth', '300');
  await flushPersistentKv();
  assert.equal(notifications, 0);
  const config = { ...locale.getLocaleEnhancementConfig(), profile: 'strict' as const };
  locale.saveLocaleEnhancementConfig(config);
  assert.equal(notifications, 1);
  locale.saveLocaleEnhancementConfig(config);
  await flushPersistentKv();
  assert.equal(notifications, 1);
  reportPersistenceIssue('codeghost.fixture', '合成存储失败');
  assert.equal(notifications, 1);
  events.get('storage')?.({ key: 'codeghost.leftWidth' });
  events.get('storage')?.({ key: 'codeghost.locale-enhancement.v1' });
  assert.equal(notifications, 1);
  persistentStorage.setItem('codeghost.locale-enhancement.v1', JSON.stringify({ ...config, profile: 'off' }));
  events.get('storage')?.({ key: null });
  assert.equal(notifications, 2);
  locale.resetLocaleEnhancementConfig();
  assert.equal(notifications, 3);
  unsubscribe();
  locale.saveLocaleEnhancementConfig(config);
  assert.equal(notifications, 3);
  assert.equal(events.size, 0);
  await flushPersistentKv();
});
