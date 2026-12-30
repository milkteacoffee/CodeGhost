import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async () => null) } } });
const { desktopGatewayPresets, gatewayAddress, isUnusedGatewayPlaceholder, openSubscriptionGateway, subscriptionGateways } = await import('../api/subscriptionGateways');
const { getModelRoutingConfig, getProviderOverride, saveProviderOverride, getEffectiveEndpoint, createRelayGroup } = await import('../api/providerConfig');
const { outboundOutputLimit, resolveModelRequestBudget } = await import('../api/modelRequestBudget');
const { streamChatDetailed } = await import('../api/chat');

test('桌面第三方只展示两个预设，读取列表不创建空连接', () => {
  assert.deepEqual(desktopGatewayPresets.map(entry => entry.name), ['Cockpit Tools', 'TRAE']);
  assert.equal(storage.size, 0);
});

test('只隐藏旧版未配置的空网关，保留密钥、引用、分组、改名和同名自建供应商', () => {
  const id = openSubscriptionGateway('other'), saved = getProviderOverride(id), routing = getModelRoutingConfig();
  const hidden = (patch = {}, route = {}) =>
    isUnusedGatewayPlaceholder(id, { ...saved, ...patch }, false, { ...routing, ...route }, [], 'oneapi');
  assert.equal(hidden(), true);
  for (const key of [true, undefined]) {
    assert.equal(isUnusedGatewayPlaceholder(id, saved, key, routing, [], 'oneapi'), false);
  }
  assert.equal(isUnusedGatewayPlaceholder(id, saved, false, routing, [], id), false);
  assert.equal(isUnusedGatewayPlaceholder(id, saved, false, routing, [{ providerId: id }], 'oneapi'), false);
  for (const patch of [{ displayName: '测试连接' }, { subscriptionGateway: undefined }, { protocol: 'responses' },
    { enabled: true }, { baseUrl: 'https://example.org' }, { models: ['demo'] }, { nativeOutput: false }]) {
    assert.equal(hidden(patch), false);
  }
  for (const route of [{ providerOrder: [id] }, { modelOrder: { [id]: ['demo'] } }, { cheapModel: { providerId: id, model: 'demo' } }]) {
    assert.equal(hidden({}, route), false);
  }
  assert.deepEqual(getProviderOverride(id), saved);
  saveProviderOverride('oneapi-test-group', { parentProviderId: id, groupName: '兼容分组' });
  assert.equal(hidden(), false);
});

test('订阅预设初始禁用，重复打开保留协议、地址和模型，密钥分组继承网关', () => {
  const ids = new Set<string>();
  for (const item of subscriptionGateways) {
    const id = openSubscriptionGateway(item.id);
    ids.add(id);
    const saved = getProviderOverride(id);
    assert.equal(saved.enabled, false);
    assert.equal(saved.protocol, item.id === 'cockpit' ? 'responses' : 'openai');
    assert.equal(saved.nativeOutput, true);
    saveProviderOverride(id, { baseUrl: 'http://127.0.0.1:5030/v1', localAuth: true, models: ['demo'] });
    const group = getProviderOverride(createRelayGroup(id));
    assert.equal(group.subscriptionGateway, item.id);
    assert.equal(group.localAuth, true);
    assert.equal(openSubscriptionGateway(item.id), id);
    assert.deepEqual(getProviderOverride(id).models, ['demo']);
    assert.equal(getEffectiveEndpoint(id), 'http://127.0.0.1:5030/v1/' + (item.id === 'cockpit' ? 'responses' : 'chat/completions'));
  }
  assert.equal(ids.size, subscriptionGateways.length);
});

test('回环地址与 HTTPS 网关分开处理，拒绝 URL 凭据、附加参数和远程明文地址', () => {
  assert.deepEqual(gatewayAddress('http://localhost:8080/v1/'), { base: 'http://127.0.0.1:8080/v1', local: true });
  assert.deepEqual(gatewayAddress('http://[::1]:9000/v1'), { base: 'http://[::1]:9000/v1', local: true });
  assert.deepEqual(gatewayAddress('https://api.example/v1'), { base: 'https://api.example/v1', local: false });
  for (const bad of ['https://user:pass@example.org/v1', 'http://localhost.example.org', 'http://192.168.1.2',
    'https://example.org/v1?token=fixture', 'https://example.org/v1#x', 'ftp://localhost', 'not a URL']) {
    assert.throws(() => gatewayAddress(bad));
  }
});

test('Cockpit 服务地址和完整调用地址统一到同一目录，反向代理前缀保持不变', () => {
  for (const suffix of ['', '/', '/v1/', '/v1/models', '/v1/responses', '/v1/chat/completions', '/v1/messages']) {
    assert.deepEqual(gatewayAddress('http://localhost:8100' + suffix, 'cockpit'), { base: 'http://127.0.0.1:8100/v1', local: true });
  }
  assert.equal(gatewayAddress('https://proxy.example/pool/v1/models/', 'cockpit').base, 'https://proxy.example/pool/v1');
  assert.equal(gatewayAddress('https://proxy.example', 'other').base, 'https://proxy.example');
});

test('跟随模型时仍保留显式输出上限、费用预约和 Anthropic 必填字段', () => {
  const providerId = openSubscriptionGateway('other'), target = { providerId, model: 'demo' };
  const automatic = resolveModelRequestBudget({ target });
  assert.equal(outboundOutputLimit(providerId, automatic), undefined);
  assert.equal(outboundOutputLimit(providerId, automatic, 123), 123);
  assert.equal(outboundOutputLimit(providerId, resolveModelRequestBudget({ target, maxOutputTokens: 1 })), 1);
  saveProviderOverride(providerId, { protocol: 'anthropic' });
  assert.equal(outboundOutputLimit(providerId, automatic), automatic.maxOutputTokens);
  saveProviderOverride(providerId, { protocol: 'openai', nativeOutput: false });
  assert.equal(outboundOutputLimit(providerId, automatic), automatic.maxOutputTokens);
  saveProviderOverride(providerId, { nativeOutput: true, modelCapabilities: { demo: { maxOutputTokens: 777 } } });
  assert.equal(outboundOutputLimit(providerId, resolveModelRequestBudget({ target })), 777);
});

test('原生 Gemini 允许思考预算超过本地估算，同时遵守明确上限', () => {
  const providerId = openSubscriptionGateway('other'), target = { providerId, model: 'fixture-gemini' };
  saveProviderOverride(providerId, { protocol: 'gemini', nativeOutput: true,
    modelCapabilities: { [target.model]: { thinkingBudgetTokens: 32768 } } });
  const estimate = resolveModelRequestBudget({ target });
  assert.ok(estimate.maxOutputTokens >= 32768);
  assert.equal(outboundOutputLimit(providerId, estimate), undefined);
  assert.throws(() => resolveModelRequestBudget({ target, maxOutputTokens: 4096 }), /Gemini思考预算/);
});

test('订阅主对话实际请求省略默认长度，指定单次上限时保留各协议字段', async () => {
  for (const kind of ['cockpit', 'trae'] as const) {
    const id = openSubscriptionGateway(kind);
    const model = kind === 'cockpit' ? 'workbuddy/acp-demo' : 'demo';
    saveProviderOverride(id, { enabled: true, baseUrl: 'https://gateway.example/v1', localAuth: false, models: [model] });
    const responses = kind === 'cockpit';
    const wire = responses ? [{ type: 'response.output_text.delta', delta: 'OK' },
      { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 2, output_tokens: 1 } } }]
      : [{ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }, '[DONE]'];
    for (const limit of [undefined, 7000]) {
      const sent: { url: string; body: Record<string, unknown> }[] = [];
      globalThis.fetch = async (url, init) => {
        sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response(wire.map(frame => 'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n').join(''),
          { headers: { 'content-type': 'text/event-stream' } });
      };
      const result = await streamChatDetailed(id, model, [{ role: 'user', content: 'synthetic' }], () => undefined,
        undefined, [], 'synthetic-key', undefined, undefined, { singleProvider: true, maxAttempts: 1, maxOutputTokens: limit });
      assert.equal(result.text, 'OK');
      assert.equal(sent.length, 1);
      assert.equal(sent[0].url, 'https://gateway.example/v1/' + (responses ? 'responses' : 'chat/completions'));
      assert.equal(sent[0].body[responses ? 'max_output_tokens' : 'max_tokens'], limit);
      assert.equal(sent[0].body.model, model);
      assert.equal(sent[0].body.max_completion_tokens, undefined);
    }
  }
});
