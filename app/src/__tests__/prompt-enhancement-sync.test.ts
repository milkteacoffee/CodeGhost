import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const disk = new Map<string, string>();
const delegate = createPersistentKvFixture(async command => command === 'list_configured_providers' ? [] : null, disk);
let conflict = false;
const invoke = async (command: string, args: Record<string, unknown>) => {
  if (conflict && command === 'persistent_kv_compare_exchange') return { swapped: false, currentValue: '{}' };
  return delegate(command, args);
};
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
const { hydratePersistentKv, persistentStorage, flushPersistentKv } = await import('../api/persistentKv');
await hydratePersistentKv();
const { readPromptEnhancementSettings, savePromptEnhancementSettings } = await import('../api/promptEnhancementSettings');
const { ideConfiguration } = await import('../api/ideConfiguration');
const { inspectIdeSync } = await import('../api/ideSync');
const key = 'codeghost.prefs.v1';

test('真实共享存储合同：插件模板写入PC偏好，探针感知变化且不发网络请求', async () => {
  persistentStorage.setItem(key, JSON.stringify({ model: 'fixture', retained: 1 })); await flushPersistentKv();
  const current = await ideConfiguration();
  const before = await inspectIdeSync('D:/fixture/template', '', async key => disk.get(key) ?? null);
  const saved = await ideConfiguration({ action: 'savePromptEnhancement', expectedTemplate: current.promptEnhancement.template,
    promptEnhancement: { template: '共享规则：{{prompt}}' } });
  assert.equal(saved.networkRequests, 0); assert.equal((await readPromptEnhancementSettings()).template, '共享规则：{{prompt}}');
  assert.equal(JSON.parse(disk.get(key)!).retained, 1);
  const after = await inspectIdeSync('D:/fixture/template', '', async key => disk.get(key) ?? null);
  assert.notEqual(before.configurationRevision, after.configurationRevision);
  await assert.rejects(ideConfiguration({ action: 'savePromptEnhancement' }), /配置无效/);
  await assert.rejects(ideConfiguration({ action: 'savePromptEnhancement', promptEnhancement: { template: '{{prompt}}' } }), /配置无效/);
  await assert.rejects(savePromptEnhancementSettings({ template: '{{prompt}}' }, current.promptEnhancement.template), /另一端修改/);
  persistentStorage.removeItem(key); await flushPersistentKv();
  assert.ok((await readPromptEnhancementSettings()).template.includes('{{prompt}}'));
});

test('模板并发写入冲突拒绝覆盖，损坏或非对象偏好不返回内部原文', async () => {
  const current = await readPromptEnhancementSettings(); conflict = true;
  await assert.rejects(savePromptEnhancementSettings({ template: '新规则：{{prompt}}' }, current.template), /偏好已变化/);
  conflict = false;
  for (const raw of ['null', '[]', '"text"']) {
    persistentStorage.setItem(key, raw); await flushPersistentKv();
    await assert.rejects(readPromptEnhancementSettings(), /偏好格式无效/);
  }
  disk.set(key, '{bad');
  await assert.rejects(readPromptEnhancementSettings(), /偏好格式无效|配置|存储/);
});

test('旧模板客户端保存不能清除独立模型，完整配置CAS检测模型并发变化', async () => {
  const model = { providerId: 'qwen', model: 'fixture-enhancer' };
  persistentStorage.setItem(key, JSON.stringify({ model: 'main-model', providerId: 'main-provider',
    promptEnhancement: { template: '{{prompt}}', model } })); await flushPersistentKv();
  const before = await readPromptEnhancementSettings();
  const saved = await savePromptEnhancementSettings({ template: '新模板：{{prompt}}' }, before.template);
  assert.deepEqual(saved.model, model);
  const prefs = JSON.parse(disk.get(key)!); assert.equal(prefs.model, 'main-model'); assert.equal(prefs.providerId, 'main-provider');
  await assert.rejects(savePromptEnhancementSettings({ template: '{{prompt}}' }, before), /另一端修改/);
  const latest = await readPromptEnhancementSettings();
  const local = await savePromptEnhancementSettings({ template: latest.template }, latest);
  assert.equal(local.model, undefined); assert.equal((await ideConfiguration()).current.model, 'main-model');
});
