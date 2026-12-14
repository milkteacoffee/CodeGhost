import assert from 'node:assert/strict';
import test from 'node:test';
import { executionPreferenceOptions, getExecutionPreferences, loadExecutionPreferences, normalizeExecutionPreferences, saveExecutionPreferences } from '../api/executionPreferences';
import { persistentStorage } from '../api/persistentKv';
import { visibleSettingsTab } from '../api/settingsViewPrefs';

const key = 'codeghost.prefs.v1';
const values = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
test('电脑默认关闭，异常字段不启用能力，文件范围与桌面权限独立', async () => {
  assert.equal(visibleSettingsTab('security', false), 'security');
  assert.equal(visibleSettingsTab('capabilities', false), 'capabilities');
  assert.equal(visibleSettingsTab('language', false), 'general');
  assert.equal(visibleSettingsTab('language', true), 'language');
  for (const value of [undefined, null, {}, [], 'true', { computerEnabled: 'true', accessScope: 'root' }]) {
    assert.deepEqual(normalizeExecutionPreferences(value), { accessScope: 'project', computerEnabled: false });
  }
  assert.deepEqual(executionPreferenceOptions({ accessScope: 'project', computerEnabled: true }), {
    accessScope: 'project', computerAllowed: true, computerTarget: 'desktop-auto',
  });
  assert.equal(executionPreferenceOptions({ accessScope: 'machine', computerEnabled: false }).computerTarget, undefined);
  persistentStorage.removeItem(key);
  assert.deepEqual(getExecutionPreferences(), { accessScope: 'project', computerEnabled: false });
  assert.deepEqual(await loadExecutionPreferences(), getExecutionPreferences());
});

test('权限保存保留外观和选模，同期权限冲突不覆盖，重新读取后可关闭', async () => {
  persistentStorage.setItem(key, JSON.stringify({ themeMode: 'light', model: 'fixture' }));
  const before = await loadExecutionPreferences();
  const saved = await saveExecutionPreferences({ accessScope: 'machine', computerEnabled: true }, before);
  assert.deepEqual(getExecutionPreferences(), saved);
  assert.equal(JSON.parse(persistentStorage.getItem(key)!).model, 'fixture');
  await assert.rejects(saveExecutionPreferences(before, before), /另一端修改/);
  assert.deepEqual(await loadExecutionPreferences(), saved);
  await saveExecutionPreferences(before, saved);
  assert.equal((await loadExecutionPreferences()).computerEnabled, false);
});

test('无效偏好拒绝读取和写入，保留原始内容', async () => {
  for (const raw of ['null', '[]', '1']) {
    persistentStorage.setItem(key, raw);
    assert.throws(getExecutionPreferences, /格式无效/);
    await assert.rejects(loadExecutionPreferences(), /格式无效/);
    await assert.rejects(saveExecutionPreferences({ accessScope: 'project', computerEnabled: true }, { accessScope: 'project', computerEnabled: false }), /格式无效/);
    assert.equal(persistentStorage.getItem(key), raw);
  }
  persistentStorage.removeItem(key);
});

test('同一前像的两个并发保存仅一个成功，不覆盖首个权限选择', async () => {
  persistentStorage.removeItem(key);
  const before = await loadExecutionPreferences();
  const results = await Promise.allSettled([
    saveExecutionPreferences({ accessScope: 'machine', computerEnabled: false }, before),
    saveExecutionPreferences({ accessScope: 'project', computerEnabled: true }, before),
  ]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(results.filter(item => item.status === 'rejected').length, 1);
  assert.deepEqual(await loadExecutionPreferences(), { accessScope: 'machine', computerEnabled: false });
  await assert.rejects(saveExecutionPreferences({ accessScope: 'project', computerEnabled: true }, before), /另一端修改/);
  persistentStorage.removeItem(key);
});
