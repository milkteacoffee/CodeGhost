import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
const disk = new Map<string, string>(), mirror = new Map<string, string>();
const native = createPersistentKvFixture(async () => null, disk);
let intercept: ((key: string, args: Record<string, unknown>) => unknown) | undefined;
Object.assign(globalThis, { localStorage: { getItem: (k: string) => mirror.get(k) ?? null, setItem: (k: string, v: string) => mirror.set(k, v), removeItem: (k: string) => mirror.delete(k) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke: async (command: string, args: Record<string, unknown> = {}) => {
    if (command === 'persistent_kv_compare_exchange') { const result = intercept?.(String(args.key), args); if (result !== undefined) return result; }
    return native(command, args);
  } } } } });
const kv = await import('../api/persistentKv'); await kv.hydratePersistentKv();
const { resetRecoveryUi, undoRecoveryUi, uiRecoveryStatus, UI_RECOVERY_KEY, RECOVERY_UI_DEFAULTS } = await import('../api/recoverySettings');
const key = 'codeghost.prefs.v1';
function seed(prefs: unknown) { intercept = undefined; disk.clear(); disk.set(key, JSON.stringify(prefs)); }

test('只备份并重置六项界面字段，模型、权限、预算与未知字段保持；撤销保留其他新修改', async () => {
  const before = { themeMode: 'light', themeColor: '#123456', accentColor: '#abcdef', textSize: 'large', sidebarCollapsed: false,
    reviewCollapsed: false, providerId: 'fixture-provider', model: 'fixture-model', exec: 'fullauto', ctxMax: 1234, custom: { keep: true } };
  seed(before); assert.equal((await uiRecoveryStatus()).available, false);
  assert.deepEqual(await resetRecoveryUi(), RECOVERY_UI_DEFAULTS);
  assert.equal((await uiRecoveryStatus()).available, true);
  const point = JSON.parse(disk.get(UI_RECOVERY_KEY)!);
  assert.deepEqual(Object.keys(point.fields).sort(), Object.keys(RECOVERY_UI_DEFAULTS).sort());
  assert.ok(!disk.get(UI_RECOVERY_KEY)!.includes('fixture-provider'));
  assert.equal(JSON.parse(disk.get(key)!).model, before.model);
  disk.set(key, JSON.stringify({ ...JSON.parse(disk.get(key)!), model: 'new-model' }));
  const patch = await undoRecoveryUi(); assert.equal(patch.themeMode, 'light');
  assert.deepEqual(JSON.parse(disk.get(key)!), { ...before, model: 'new-model' });
  assert.equal((await uiRecoveryStatus()).available, false);
});
test('已有恢复点不覆盖，重置后新界面修改不被撤销吞掉', async () => {
  seed({ themeMode: 'light' }); await resetRecoveryUi();
  const point = disk.get(UI_RECOVERY_KEY);
  await assert.rejects(resetRecoveryUi, /已有界面恢复点/); assert.equal(disk.get(UI_RECOVERY_KEY), point);
  disk.set(key, JSON.stringify({ ...JSON.parse(disk.get(key)!), textSize: 'large' }));
  await assert.rejects(undoRecoveryUi, /界面设置已改变/); assert.equal(disk.get(UI_RECOVERY_KEY), point);
});
test('备份写失败不改偏好；偏好并发冲突保留恢复点且可安全撤销未执行的重置', async () => {
  seed({ themeMode: 'light', model: 'before' }); const before = disk.get(key);
  intercept = k => { if (k === UI_RECOVERY_KEY) throw Error('合成备份写盘失败'); };
  await assert.rejects(resetRecoveryUi, /写盘失败/); assert.equal(disk.get(key), before);
  intercept = k => k === key ? { swapped: false, currentValue: disk.get(key) } : undefined;
  await assert.rejects(resetRecoveryUi, /其他窗口修改/); assert.ok(disk.has(UI_RECOVERY_KEY));
  intercept = undefined; disk.set(key, JSON.stringify({ themeMode: 'light', model: 'concurrent' }));
  await undoRecoveryUi(); assert.equal(JSON.parse(disk.get(key)!).model, 'concurrent');
});
test('损坏偏好或字段拒绝默认覆盖，恢复点格式受限且无备份时不能撤销', async () => {
  for (const raw of ['{broken', '[]', 'null', '{"themeMode":"invalid"}', '{"accentColor":"secret"}', '{"sidebarCollapsed":1}']) {
    disk.clear(); disk.set(key, raw); await assert.rejects(resetRecoveryUi); assert.equal(disk.get(key), raw); assert.equal(disk.has(UI_RECOVERY_KEY), false);
  }
  seed({}); await assert.rejects(undoRecoveryUi, /暂无/);
  for (const point of [{}, { schemaVersion: 1, createdAt: -1 }, { schemaVersion: 1, createdAt: 1, fields: {} }]) {
    disk.set(UI_RECOVERY_KEY, JSON.stringify(point)); await assert.rejects(uiRecoveryStatus);
  }
});
test('撤销写入及备份消费均使用比较交换，失败保留原恢复点可重试', async () => {
  seed({ themeMode: 'light' }); await resetRecoveryUi(); const point = disk.get(UI_RECOVERY_KEY);
  intercept = k => k === key ? { swapped: false, currentValue: disk.get(key) } : undefined;
  await assert.rejects(undoRecoveryUi, /并发冲突/); assert.equal(disk.get(UI_RECOVERY_KEY), point);
  intercept = (k, args) => k === UI_RECOVERY_KEY && args.value === null ? { swapped: false, currentValue: point } : undefined;
  await assert.rejects(undoRecoveryUi, /恢复点已变化/); assert.equal(JSON.parse(disk.get(key)!).themeMode, 'light');
  intercept = undefined; await undoRecoveryUi(); assert.equal(disk.has(UI_RECOVERY_KEY), false);
});
test('缺省字段恢复为缺省而非扩写整份偏好；旧主题仅在界面归一到暗色', async () => {
  disk.clear(); await resetRecoveryUi(); await undoRecoveryUi(); assert.deepEqual(JSON.parse(disk.get(key)!), {});
  seed({ model: 'preserved' }); await resetRecoveryUi(); await undoRecoveryUi();
  assert.deepEqual(JSON.parse(disk.get(key)!), { model: 'preserved' });
  seed({ themeMode: 'minimal' }); await resetRecoveryUi();
  assert.equal((await undoRecoveryUi()).themeMode, 'dark');
  assert.equal(JSON.parse(disk.get(key)!).themeMode, 'minimal');
});

test('系统模式可备份撤销，旧自定义原值保留在存储但不再进入自定义渲染', async () => {
  for (const mode of ['system', 'custom']) {
    seed({ themeMode: mode, themeColor: '#ff00ff', model: 'keep' }); await resetRecoveryUi();
    const patch = await undoRecoveryUi(); assert.equal(patch.themeMode, mode === 'custom' ? 'dark' : 'system');
    assert.equal(JSON.parse(disk.get(key)!).themeMode, mode); assert.equal(JSON.parse(disk.get(key)!).model, 'keep');
  }
});
