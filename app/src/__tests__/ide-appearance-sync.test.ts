import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { DEFAULT_APPEARANCE } from '../api/appearance';
const disk = new Map<string, string>();
const secrets = new Map<string, string>();
let catalogMode = 'success';
const invoke = createPersistentKvFixture(async (command, args) => {
  if (command === 'list_configured_providers') return [];
  if (command === 'set_api_key') { secrets.set(String(args?.providerId), String(args?.apiKey)); return; }
  if (command === 'get_api_key') return secrets.get(String(args?.providerId)) ?? '';
  if (command === 'delete_api_key') { secrets.delete(String(args?.providerId)); return; }
  if (command === 'discover_model_catalog') {
    if (catalogMode === 'failure') throw new Error('合成服务暂不可用');
    if (catalogMode === 'empty') return [];
    if (catalogMode === 'stale') saveProviderOverride('vllm', { models: ['concurrent-change'] });
    return [{ id: 'catalog-local', capabilities: { tools: true, contextTokens: 32000 } }];
  }
  throw new Error('未授权的合成桥接调用：' + command);
}, disk);
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
const { hydratePersistentKv, flushPersistentKv, persistentStorage } = await import('../api/persistentKv');
await hydratePersistentKv();
const { ideConfiguration } = await import('../api/ideConfiguration');
const { inspectIdeSync } = await import('../api/ideSync');
const { saveProviderOverride, isTextOnlyLocalModel } = await import('../api/providerConfig');

test('插件外观写入 PC 同一个偏好键，保留模型、会话和其他未知字段', async () => {
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ model: 'synthetic-model', providerId: 'lmstudio', customLegacy: 19 }));
  await flushPersistentKv();
  const before = await inspectIdeSync('D:/fixture/workspace', '', async key => disk.get(key) ?? null);
  const result = await ideConfiguration({ action: 'saveAppearance', appearancePatch: { themeMode: 'oled', accentColor: '#8b5cf6',
    appearance: { ...DEFAULT_APPEARANCE, density: 'comfortable', codeFont: 'fira', reducedMotion: true } } });
  await flushPersistentKv();
  const saved = JSON.parse(disk.get('codeghost.prefs.v1')!);
  assert.equal(saved.customLegacy, 19); assert.equal(saved.model, 'synthetic-model');
  assert.equal(saved.themeMode, 'oled'); assert.equal(saved.appearance.codeFont, 'fira');
  assert.equal(result.appearance.appearance.density, 'comfortable');
  const after = await inspectIdeSync('D:/fixture/workspace', '', async key => disk.get(key) ?? null);
  assert.notEqual(before.configurationRevision, after.configurationRevision);
  await assert.rejects(ideConfiguration({ action: 'saveAppearance', appearancePatch: { accentColor: 'red;--x:url(secret)' } }), /格式/);
  await assert.rejects(ideConfiguration({ action: 'saveAppearance' }), /格式/);
});

test('旧 PC 偏好迁移及从 PC 更新后的插件读取，金额和凭据不进入外观投影', async () => {
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ textSize: 'large' }));
  const first = await ideConfiguration();
  assert.equal(first.appearance.appearance.textScale, 'large'); assert.equal(first.appearance.themeMode, 'system');
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ themeMode: 'light', accentColor: '#10b981', appearance: { ...DEFAULT_APPEARANCE, codeTheme: 'one-dark' } }));
  const second = await ideConfiguration();
  assert.equal(second.appearance.appearance.codeTheme, 'one-dark'); assert.equal(second.appearance.themeMode, 'light');
  assert.doesNotMatch(JSON.stringify(second.appearance), /apiKey|synthetic-local-key/);
});

test('插件新增通用本地服务时严格验证地址，并用系统凭据库保存可选密钥', async () => {
  let config = await ideConfiguration();
  await assert.rejects(ideConfiguration({ action: 'saveProvider', revision: config.revision, providerId: 'vllm', enabled: true,
    baseUrl: 'https://remote.test/v1', protocol: 'openai', models: ['fixture'] }), /回环/);
  config = await ideConfiguration({ action: 'saveProvider', revision: config.revision, providerId: 'vllm', enabled: true,
    baseUrl: 'http://127.0.0.1:8000/v1', protocol: 'openai', models: ['fixture'], apiKey: 'synthetic-local-key' });
  assert.equal(secrets.get('vllm'), 'synthetic-local-key'); assert.doesNotMatch(JSON.stringify(config), /synthetic-local-key/);
  assert.equal(config.providers.find(item => item.id === 'vllm')?.models[0].id, 'fixture');
  await flushPersistentKv();
});

test('原生边界代存密钥后以无敏感信息标记启用本机鉴权，旧配置读取不丢失该状态', async () => {
  let config = await ideConfiguration();
  config = await ideConfiguration({ action: 'saveProvider', revision: config.revision, providerId: 'local-openai',
    enabled: true, baseUrl: 'http://localhost:19001/v1', protocol: 'openai', models: ['fixture'], localAuth: true });
  const { getProviderOverride } = await import('../api/providerConfig');
  assert.equal(getProviderOverride('local-openai').localAuth, true);
  await ideConfiguration({ action: 'saveProvider', revision: config.revision, providerId: 'local-openai',
    enabled: true, baseUrl: 'http://localhost:19001/v1', protocol: 'openai', models: ['fixture'] });
  assert.equal(getProviderOverride('local-openai').localAuth, true);
  await flushPersistentKv();
});

test('本地模型目录真实核心处理正常、空目录、服务失败、过期响应与工具能力覆盖', async () => {
  let config = await ideConfiguration();
  await assert.rejects(ideConfiguration({ action: 'discoverLocalModels', revision: config.revision, providerId: 'deepseek' }), /只能/);
  for (const [mode, message] of [['empty', /未返回/], ['failure', /暂不可用/], ['stale', /已变化/]] as const) {
    catalogMode = mode; config = await ideConfiguration();
    await assert.rejects(ideConfiguration({ action: 'discoverLocalModels', revision: config.revision, providerId: 'vllm', baseUrl: 'http://127.0.0.1:8000/v1' }), message);
  }
  catalogMode = 'success'; config = await ideConfiguration();
  config = await ideConfiguration({ action: 'discoverLocalModels', revision: config.revision, providerId: 'vllm', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: 'synthetic-local-key' });
  assert.equal(config.providers.find(item => item.id === 'vllm')?.models[0].id, 'catalog-local');
  assert.equal(isTextOnlyLocalModel('vllm', 'catalog-local'), false);
  config = await ideConfiguration({ action: 'saveProvider', revision: config.revision, providerId: 'vllm', enabled: true,
    baseUrl: 'http://127.0.0.1:8000/v1', protocol: 'openai', models: ['catalog-local'], capabilities: { 'catalog-local': { tools: false } } });
  assert.equal(isTextOnlyLocalModel('vllm', 'catalog-local'), true);
  await assert.rejects(ideConfiguration({ action: 'discoverLocalModels', revision: config.revision, providerId: 'vllm', baseUrl: 'https://remote.test/v1' }), /回环/);
});

test('损坏偏好拒绝覆盖；旧字号与独立选项的并发合并保留其他偏好', async () => {
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ textSize: 'large' }));
  await ideConfiguration({ action: 'saveAppearance', appearancePatch: {}, appearanceFields: { density: 'standard' } });
  let config = await ideConfiguration(); assert.equal(config.appearance.appearance.textScale, 'large');
  await ideConfiguration({ action: 'saveAppearance', appearancePatch: {}, appearanceFields: { codeTheme: 'dracula' } });
  config = await ideConfiguration(); assert.equal(config.appearance.appearance.density, 'standard');
  for (const raw of ['[]', 'null', '"invalid"']) {
    persistentStorage.setItem('codeghost.prefs.v1', raw);
    await assert.rejects(ideConfiguration({ action: 'saveAppearance', appearancePatch: { themeMode: 'light' } }), /原配置已保留/);
    assert.equal(persistentStorage.getItem('codeghost.prefs.v1'), raw);
  }
  persistentStorage.setItem('codeghost.prefs.v1', '{}');
});

test('单字段外观合并、无密钥发现、坏协议与非法密钥都保持边界', async () => {
  await ideConfiguration({ action: 'saveAppearance', appearancePatch: { themeMode: 'light' } });
  assert.equal((await ideConfiguration()).appearance.appearance.textScale, 'standard');
  let config = await ideConfiguration();
  config = await ideConfiguration({ action: 'discoverLocalModels', revision: config.revision, providerId: 'lmstudio', baseUrl: 'http://localhost:1234/v1' });
  const input = { action: 'saveProvider' as const, revision: config.revision, providerId: 'lmstudio', enabled: true,
    protocol: 'openai' as const, baseUrl: 'http://localhost:1234/v1', models: ['fixture'] };
  await assert.rejects(ideConfiguration({ ...input, protocol: 'responses' }), /OpenAI/);
  await assert.rejects(ideConfiguration({ ...input, capabilities: { fixture: { tools: 'bad' as never } } }), /能力格式/);
  for (const apiKey of [12, 'bad\nkey', 'x'.repeat(16385)]) {
    await assert.rejects(ideConfiguration({ ...input, apiKey: apiKey as string }), /密钥格式/);
  }
  config = await ideConfiguration({ ...input, apiKey: '' });
  assert.equal(config.providers.find(item => item.id === 'lmstudio')?.models[0].id, 'fixture');
  const read = persistentStorage.getItem;
  persistentStorage.getItem = key => key === 'codeghost.prefs.v1' ? '{' : read(key);
  try { await assert.rejects(ideConfiguration(), /原配置已保留/); }
  finally { persistentStorage.getItem = read; }
  await flushPersistentKv();
});
