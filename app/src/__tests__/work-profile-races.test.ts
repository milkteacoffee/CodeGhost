import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const disk = new Map<string, string>(), browser = new Map<string, string>();
const PREFS = 'codeghost.prefs.v1', AGENT = 'codeghost.agent-settings.v1';
let beforeInvoke: ((command: string, args?: Record<string, unknown>) => void) | undefined;
const fixture = createPersistentKvFixture(async command => command === 'list_configured_providers' ? [] : null, disk);
const invoke = async (command: string, args?: Record<string, unknown>) => {
  beforeInvoke?.(command, args); return fixture(command, args);
};
Object.assign(globalThis, { localStorage: { getItem: (key: string) => browser.get(key) ?? null,
  setItem: (key: string, value: string) => browser.set(key, value), removeItem: (key: string) => browser.delete(key) },
  window: { __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
const { hydratePersistentKv, readPersistentItem, flushPersistentKv } = await import('../api/persistentKv');
await hydratePersistentKv();
const { workProfileCommand: command } = await import('../api/workProfileCommands');
const { personalizationCommand } = await import('../api/personalizationCommands');
const { ideManagement } = await import('../api/ideManagement');

async function reset() {
  beforeInvoke = undefined;
  disk.set(PREFS, '{}'); disk.set(AGENT, '{}'); disk.set('codeghost.user-memory.v1', '[]');
  disk.set('codeghost.provider-config.v1', JSON.stringify({ providers: { deepseek: { enabled: true, models: ['fixture-model'] } } }));
  for (const key of [PREFS, AGENT, 'codeghost.user-memory.v1', 'codeghost.provider-config.v1']) { await readPersistentItem(key); }
  const snapshot = await command({ command: 'read' });
  const created = await command({ command: 'create', name: '测试画像', revision: snapshot.revision });
  await command({ command: 'activate', id: created.profiles[0].id, revision: created.revision });
}
function switchDuringRead() {
  beforeInvoke = (name, args) => {
    if (name !== 'persistent_kv_get' || args?.key !== AGENT) { return; }
    beforeInvoke = undefined;
    const prefs = JSON.parse(disk.get(PREFS)!);
    prefs.workProfiles.activeId = null; prefs.workProfiles.activation = crypto.randomUUID();
    disk.set(PREFS, JSON.stringify(prefs));
  };
}

test('原生输出风格与IDE设置在读取期间切换画像时拒绝迟到保存', async () => {
  for (const kind of ['output', 'general'] as const) {
    await reset();
    const persona = await personalizationCommand({ command: 'read' });
    const general = await ideManagement('', { action: 'general' });
    const before = disk.get(AGENT);
    switchDuringRead();
    await assert.rejects(kind === 'output'
      ? personalizationCommand({ command: 'saveOutputStyle', value: 'review', expected: 'default', scope: persona.scope })
      : ideManagement('', { action: 'saveGeneral', revision: general.revision, patch: { autoVerifyAfterEdits: false } }), /已切换|另一端/);
    assert.equal(disk.get(AGENT), before);
    assert.equal(JSON.parse(disk.get(PREFS)!).workProfiles.profiles[0].agent.outputStyleId, 'default');
  }
});

test('主任务模型选择在异步读取期间切换画像时保留新画像模型', async () => {
  await reset();
  const persona = await personalizationCommand({ command: 'read' });
  beforeInvoke = name => {
    if (name !== 'list_configured_providers') { return; }
    beforeInvoke = undefined;
    const prefs = JSON.parse(disk.get(PREFS)!);
    prefs.workProfiles.activeId = null; prefs.workProfiles.activation = crypto.randomUUID();
    prefs.providerId = ''; prefs.model = '';
    disk.set(PREFS, JSON.stringify(prefs));
  };
  const model = persona.configuration.providers.find(provider => provider.id === 'deepseek')!.models[0].id;
  await assert.rejects(personalizationCommand({ command: 'selectMain', providerId: 'deepseek', model,
    revision: persona.configuration.revision, scope: persona.scope }), /已切换/);
  assert.equal(JSON.parse(disk.get(PREFS)!).model, '');
  beforeInvoke = undefined;
  await assert.doesNotReject(flushPersistentKv());
});

test('当前画像正常选模可保存，输出风格并发冲突保留另一端配置', async () => {
  await reset();
  const persona = await personalizationCommand({ command: 'read' });
  const selected = await personalizationCommand({ command: 'selectMain', providerId: 'deepseek', model: 'fixture-model',
    revision: persona.configuration.revision });
  assert.equal(selected.configuration.current?.model, 'fixture-model');
  beforeInvoke = (name, args) => {
    if (name !== 'persistent_kv_compare_exchange' || args?.key !== PREFS) { return; }
    beforeInvoke = undefined;
    const prefs = JSON.parse(disk.get(PREFS)!);
    prefs.workProfiles.profiles[0].agent.outputStyleId = 'concise'; disk.set(PREFS, JSON.stringify(prefs));
  };
  await assert.rejects(personalizationCommand({ command: 'saveOutputStyle', value: 'review', expected: 'default', scope: selected.scope }), /另一端/);
  assert.equal(JSON.parse(disk.get(PREFS)!).workProfiles.profiles[0].agent.outputStyleId, 'concise');
});
