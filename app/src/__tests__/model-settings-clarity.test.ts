import assert from 'node:assert/strict';
import { test } from 'node:test';
import { savedSettingsModels, connectionGenerationEndpoints } from '../api/modelSettingsPresentation';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { GenerationEndpoint } from '../api/generation/types';

Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async () => null) } } });
const config = await import('../api/providerConfig');
const { providerById } = await import('../data/providers');
const { publicGenerationUrl, validateGenerationEndpoint } = await import('../api/generation/registry');
const { modelBaseUrlInput, prepareModelCatalog, modelCatalogDraftIdentity, requestModelCatalog } = await import('../api/modelCatalogDiscovery');
const endpoint: GenerationEndpoint = { id: 'fixture-image', providerId: 'oneapi-fixture', kind: 'image', shape: 'openai-images',
  label: '合成图片模型', baseUrl: 'https://relay.example.test/v1', models: ['configured-image'], enabled: true, verified: false };

test('模型配置只恢复用户保存项，不预选供应商推荐或空连接', () => {
  assert.deepEqual(config.getConfiguredModels(providerById('openai')), []);
  assert.equal(config.isProviderConnectionComplete('openai', true), false);
  config.saveProviderOverride('openai', { enabled: true, models: [] });
  assert.deepEqual(config.getConfiguredModels(providerById('openai')), []);
  assert.deepEqual(savedSettingsModels({}), []);
  assert.deepEqual(savedSettingsModels({ flagshipModel: 'not-configured' }), []);
  assert.deepEqual(savedSettingsModels({ enabled: true, flagshipModel: 'legacy-saved' }), ['legacy-saved']);
  assert.deepEqual(savedSettingsModels({ models: [' saved ', 'saved', '', 'other'], flagshipModel: 'unselected' }), ['saved', 'other']);
  assert.deepEqual(savedSettingsModels({ models: [], enabled: true, flagshipModel: 'stale' }), []);
});

test('生成记录仅属于当前供应商及密钥组，未配置未使用的模型不出现', () => {
  const unused = { ...endpoint, id: 'unused', models: ['unused-image'] };
  const used = { ...unused, id: 'used' };
  const foreign = { ...endpoint, id: 'foreign', providerId: 'oneapi-other' };
  const group = { ...endpoint, id: 'group', providerId: 'oneapi-fixture-keygroup' };
  const standalone = { ...endpoint, id: 'standalone', providerId: undefined };
  const entries = [endpoint, unused, used, foreign, group, standalone];
  assert.deepEqual(connectionGenerationEndpoints(entries, 'oneapi-fixture', ['configured-image'], new Set(['used', 'foreign', 'group'])).map(item => item.id), ['fixture-image', 'used']);
  assert.deepEqual(connectionGenerationEndpoints(entries, 'oneapi-fixture-keygroup', ['configured-image'], new Set()).map(item => item.id), ['group']);
  assert.deepEqual(connectionGenerationEndpoints(entries, 'unconfigured', [], new Set()), []);
  assert.equal(entries.length, 6);
});

test('远程 HTTP 须逐来源确认，协议/主机/端口变化和带凭据地址仍被拒绝', () => {
  const origin = 'http://relay.example.test:8080';
  assert.equal(config.isSafeModelBaseUrl(origin + '/v1'), false);
  assert.ok(modelBaseUrlInput(origin + '/v1').error);
  assert.equal(config.isSafeModelBaseUrl(origin + '/v1', origin), true);
  assert.deepEqual(modelBaseUrlInput(origin + '/v1', origin), { value: origin + '/v1', error: '' });
  for (const value of ['http://other.example.test:8080/v1', 'http://relay.example.test/v1',
    'http://user:secret@relay.example.test:8080/v1', origin + '/v1?key=secret', origin + '/v1#fragment', 'file:///models']) {
    assert.equal(config.isSafeModelBaseUrl(value, origin), false, value);
  }
  for (const protocol of ['openai', 'responses', 'anthropic'] as const) {
    assert.equal(config.buildModelEndpoint(origin + '/v1', protocol), '');
    assert.ok(config.buildModelEndpoint(origin + '/v1', protocol, origin).startsWith(origin));
  }
  config.saveProviderOverride('oneapi-fixture', { enabled: true, baseUrl: origin + '/v1', insecureHttpOrigin: origin,
    protocol: 'openai', models: ['configured-image'] });
  config.saveProviderOverride('oneapi-fixture-keygroup', { parentProviderId: 'oneapi-fixture', enabled: true, models: ['configured-image'] });
  assert.equal(config.getEffectiveEndpoint('oneapi-fixture'), origin + '/v1/chat/completions');
  assert.equal(config.getEffectiveEndpoint('oneapi-fixture-keygroup'), origin + '/v1/chat/completions');
  config.saveProviderOverride('oneapi-fixture', { baseUrl: 'http://other.example.test:8080/v1' });
  assert.equal(config.getEffectiveEndpoint('oneapi-fixture-keygroup'), '');
});

test('HTTP 目录请求沿用精确授权，授权变化会作废草稿身份', async () => {
  const origin = 'http://relay.example.test:8080';
  const draft = { providerId: 'oneapi-fixture', apiKey: 'synthetic-key', baseUrl: origin + '/v1', protocol: 'openai' as const, headers: {} };
  assert.equal(prepareModelCatalog(draft).ready, false);
  const prepared = prepareModelCatalog({ ...draft, insecureHttpOrigin: origin });
  assert.equal(prepared.ready, true);
  assert.notEqual(modelCatalogDraftIdentity(draft), modelCatalogDraftIdentity({ ...draft, insecureHttpOrigin: origin }));
  if (!prepared.ready) throw Error('未准备 HTTP 目录');
  const calls: Array<{ command: string; args: unknown }> = [];
  const original = window.__TAURI_INTERNALS__!.invoke;
  window.__TAURI_INTERNALS__!.invoke = async (command, args) => { calls.push({ command, args }); return [] as never; };
  try { await requestModelCatalog(prepared.request); } finally { window.__TAURI_INTERNALS__!.invoke = original; }
  assert.deepEqual(calls[0], { command: 'discover_model_catalog', args: { providerId: 'oneapi-fixture', apiKey: 'synthetic-key',
    baseUrl: origin + '/v1', insecureHttpOrigin: origin, headers: [] } });
});

test('多模态端点保留同一 HTTP 授权，不放宽产物来源规则', () => {
  const origin = 'http://relay.example.test:8080';
  assert.throws(() => publicGenerationUrl(origin + '/v1'));
  assert.equal(publicGenerationUrl(origin + '/v1', origin), origin + '/v1');
  const saved = validateGenerationEndpoint({ ...endpoint, baseUrl: origin + '/v1', insecureHttpOrigin: origin });
  assert.equal(saved.insecureHttpOrigin, origin);
  assert.throws(() => validateGenerationEndpoint({ ...saved, baseUrl: 'http://other.example.test/v1' }));
  assert.throws(() => publicGenerationUrl(origin + '/v1?key=secret', origin));
});

test('原生模型请求透传来源确认，禁用主连接时启用密钥组仍能继承', async () => {
  const origin = 'http://relay.example.test:8080';
  config.saveProviderOverride('oneapi-fixture', { enabled: false, baseUrl: origin + '/v1', insecureHttpOrigin: origin });
  config.saveProviderOverride('oneapi-fixture-keygroup', { enabled: true, parentProviderId: 'oneapi-fixture' });
  const { approvedHttpTransportOrigin } = await import('../api/curlTransport');
  assert.equal(approvedHttpTransportOrigin(origin + '/v1/chat/completions'), origin);
  assert.equal(approvedHttpTransportOrigin('http://other.example.test:8080/v1'), '');
  const { providerFetch } = await import('../api/chat');
  const original = globalThis.fetch;
  const calls: Array<{ input: unknown; init: RequestInit & { insecureHttpOrigin?: string } }> = [];
  Object.assign(window, { __CODEGHOST_NATIVE_RUNTIME__: true });
  globalThis.fetch = async (input, init) => { calls.push({ input, init: init ?? {} }); return new Response('{}'); };
  try {
    await providerFetch(origin + '/v1/chat/completions', { method: 'POST', body: '{}' });
    assert.equal(calls[0].init.insecureHttpOrigin, origin);
    await providerFetch('http://other.example.test:8080/v1', {});
    assert.equal(calls[1].init.insecureHttpOrigin, '');
    await providerFetch('http://draft.example.test/v1', {}, { insecureHttpOrigin: 'http://draft.example.test' });
    assert.equal(calls[2].init.insecureHttpOrigin, 'http://draft.example.test');
    assert.equal(calls[0].init.body, '{}');
  } finally {
    globalThis.fetch = original;
    Object.assign(window, { __CODEGHOST_NATIVE_RUNTIME__: false });
  }
});
