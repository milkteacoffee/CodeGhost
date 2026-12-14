import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCAL_MODEL_SERVICES, isLocalModelProvider, isLocalServiceModel, localModelBaseUrl } from '../api/localModelServices';
import { getEffectiveEndpoint, getConfiguredModels, hasModelAccess, saveProviderOverride, buildFailoverCandidates,
  getEffectiveProtocol, getModelRoutingConfig } from '../api/providerConfig';
import { getProviderOverride, isTextOnlyLocalModel, isProviderConnectionComplete } from '../api/providerConfig';
import { providerById } from '../data/providers';
import { prepareModelCatalog } from '../api/modelCatalogDiscovery';
import { getApiKey } from '../api/keyring';
import { streamChatDetailed, streamUnsavedConfigurationProbe } from '../api/chat';
import { selectReadOnlyModel, taskModel } from '../api/taskRouting';

const disk = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => disk.get(key) ?? null,
  setItem: (key: string, value: string) => disk.set(key, value), removeItem: (key: string) => disk.delete(key) } });

test('多服务注册到实际路由；默认不读取密钥，只允许本机回环地址', async () => {
  assert.equal(LOCAL_MODEL_SERVICES.length, 5); assert.equal(isLocalModelProvider('oneapi'), false);
  for (const service of LOCAL_MODEL_SERVICES) {
    const address = service.baseUrl || 'http://localhost:19888/v1';
    assert.equal(providerById(service.id).id, service.id);
    assert.ok(localModelBaseUrl(service.id, address));
    saveProviderOverride(service.id, { enabled: true, baseUrl: address, models: ['fixture-model'] });
    assert.equal(getConfiguredModels(providerById(service.id))[0], 'fixture-model');
    assert.equal(getEffectiveProtocol(service.id), 'openai');
    assert.equal(getEffectiveEndpoint(service.id), localModelBaseUrl(service.id, address) + '/chat/completions');
    assert.equal(hasModelAccess(service.id, ''), true); assert.equal(await getApiKey(service.id), '');
    assert.deepEqual(buildFailoverCandidates(service.id, 'fixture-model', { ...getModelRoutingConfig(), failoverEnabled: true,
      providerOrder: ['deepseek'] }), [{ providerId: service.id, model: 'fixture-model' }]);
  }
});

test('地址、模型 ID、停用和可选鉴权边界准确；不把远程地址当成本地直连', () => {
  for (const value of ['', 'file:///x', 'https://example.com/v1', 'http://127.0.0.1.evil/v1',
    'http://user@localhost:8000/v1', 'http://localhost:8000/v1?key=private', 'http://localhost/#fragment']) {
    assert.equal(localModelBaseUrl('vllm', value), '', value);
  }
  assert.equal(localModelBaseUrl('unknown', 'http://localhost'), '');
  assert.equal(localModelBaseUrl('lmstudio', 'http://[::1]:1234'), 'http://[::1]:1234/v1');
  assert.equal(localModelBaseUrl('llamacpp', 'http://localhost:8080/v1/chat/completions'), 'http://localhost:8080/v1');
  assert.equal(isLocalServiceModel('lmstudio', ''), false); assert.equal(isLocalServiceModel('lmstudio', 'a\nb'), false);
  assert.equal(isLocalServiceModel('ollama', 'remote-cloud'), false);
  saveProviderOverride('vllm', { localAuth: true }); assert.equal(hasModelAccess('vllm', ''), false);
  assert.equal(hasModelAccess('vllm', 'synthetic'), true);
  saveProviderOverride('vllm', { enabled: false }); assert.equal(getEffectiveEndpoint('vllm'), '');
});

test('本机目录允许空密钥，云端仍要求凭据；自定义地址不越过安全校验', () => {
  const draft = { providerId: 'lmstudio', apiKey: '', baseUrl: 'http://127.0.0.1:1234/v1', protocol: 'openai' as const, headers: {} };
  const local = prepareModelCatalog(draft); assert.equal(local.ready, true);
  assert.equal(prepareModelCatalog({ ...draft, providerId: 'deepseek' }).ready, false);
  assert.equal(prepareModelCatalog({ ...draft, baseUrl: 'https://remote.test/v1' }).ready, false);
});

test('未启用、缺失地址、未配置模型及工具能力三态均准确关闭或保留原有云端路径', () => {
  saveProviderOverride('llamacpp', { enabled: true, baseUrl: undefined, models: undefined, flagshipModel: '' });
  assert.equal(getEffectiveEndpoint('llamacpp'), ''); assert.deepEqual(getConfiguredModels(providerById('llamacpp')), []);
  saveProviderOverride('llamacpp', { baseUrl: 'http://localhost:8080/v1' });
  assert.deepEqual(getConfiguredModels(providerById('llamacpp')), []);
  saveProviderOverride('llamacpp', { baseUrl: 'http://localhost:8080/v1', models: ['valid', 'invalid\ncontrol', 'bad\x7f'] });
  assert.deepEqual(getConfiguredModels(providerById('llamacpp')), ['valid']);
  assert.equal(isTextOnlyLocalModel('llamacpp', 'valid'), true);
  saveProviderOverride('llamacpp', { catalogCapabilities: { valid: { tools: true } } });
  assert.equal(isTextOnlyLocalModel('llamacpp', 'valid'), false);
  saveProviderOverride('llamacpp', { modelCapabilities: { valid: { tools: false } } });
  assert.equal(isTextOnlyLocalModel('llamacpp', 'valid'), true);
  assert.equal(isTextOnlyLocalModel('deepseek', 'fixture'), false);
  assert.equal(getEffectiveProtocol('deepseek'), 'openai'); assert.ok(getEffectiveEndpoint('deepseek', 'synthetic-key'));
  const fallback = { providerId: 'llamacpp', model: 'valid' };
  assert.deepEqual(taskModel('edit', fallback), fallback);
  assert.deepEqual(selectReadOnlyModel({ fallback, needs: { tools: false, images: false } }).target, fallback);
  saveProviderOverride('llamacpp', { enabled: false }); assert.equal(isProviderConnectionComplete('llamacpp', false), false);
});

test('真实流式核心向兼容服务发送对话，空密钥不伪造 Authorization，显式密钥可用', async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown>; redirect?: RequestRedirect }> = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), headers: new Headers(options?.headers), body: JSON.parse(String(options?.body)), redirect: options?.redirect });
    return new Response('data: {"choices":[{"delta":{"content":"完整结论"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const message = [{ role: 'user' as const, content: '合成测试' }];
    const result = await streamChatDetailed('lmstudio', 'fixture-model', message, () => {}, undefined, [], '');
    assert.equal(result.text, '完整结论'); assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:1234/v1/chat/completions');
    assert.equal(calls[0].headers.has('Authorization'), false); assert.equal(calls[0].redirect, 'error');
    await streamChatDetailed('lmstudio', 'fixture-model', message, () => {}, undefined, [], 'synthetic-local-key');
    assert.equal(calls[1].headers.get('Authorization'), 'Bearer synthetic-local-key');
    await streamUnsavedConfigurationProbe({ providerId: 'lmstudio', protocol: 'openai', baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: 'synthetic-probe-key', headers: { 'x-fixture': 'probe' } }, 'fixture-model', message, []);
    assert.equal(calls[2].headers.get('x-fixture'), 'probe'); assert.equal(calls[2].redirect, 'error');
    await assert.rejects(streamChatDetailed('lmstudio', 'not-installed', message, () => {}, undefined, [], ''), /本地直连|未安装|未提供|模型/);
  } finally { globalThis.fetch = original; }
});

test('本地免密连接不扫描凭据，启用鉴权时使用原有凭据状态，坏配置不误标已连接', async () => {
  const original = (globalThis as { window?: unknown }).window;
  const { createPersistentKvFixture } = await import('./persistent-kv-fixture');
  const calls: string[][] = [];
  const invoke = createPersistentKvFixture(async (command, args) => {
    if (command === 'list_configured_providers') { calls.push(args?.providerIds as string[]); return [{ id: 'deepseek', has_key: true }, { id: 'vllm', has_key: false }]; }
    if (command === 'get_api_key') return 'synthetic-key';
    throw new Error('未授权的合成凭据调用');
  });
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke }, dispatchEvent: () => true } });
  const { listConfiguredProviders } = await import('../api/keyring');
  const { flushPersistentKv } = await import('../api/persistentKv');
  try {
    saveProviderOverride('local-openai', { enabled: true, baseUrl: 'http://localhost:18080/v1', models: ['fixture'], localAuth: false });
    saveProviderOverride('lmstudio', { enabled: true, baseUrl: undefined, models: ['fixture'], localAuth: false });
    saveProviderOverride('llamacpp', { enabled: true, baseUrl: 'http://localhost:8080/v1', models: [] });
    saveProviderOverride('vllm', { enabled: true, baseUrl: 'http://localhost:8000/v1', models: ['fixture'], localAuth: true });
    assert.deepEqual(await listConfiguredProviders(['local-openai']), ['local-openai']);
    assert.equal(calls.length, 0);
    assert.equal(await getApiKey('vllm'), 'synthetic-key');
    const configured = await listConfiguredProviders(['deepseek', 'lmstudio', 'llamacpp', 'vllm', 'local-openai']);
    assert.deepEqual(configured.sort(), ['deepseek', 'local-openai']);
    assert.equal(getProviderOverride('vllm').localAuth, true);
    await flushPersistentKv();
  } finally { if (original === undefined) delete (globalThis as { window?: unknown }).window; else Object.assign(globalThis, { window: original }); }
});
