import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { ChatResult, UnsavedProbeConfig } from '../api/chat';
import { createProbeEvidence, probeEvidenceText } from '../api/modelProbeEvidence';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async () => null) } } });
const { ModelConnectionTester } = await import('../api/modelConnectionTest');
const { streamUnsavedConfigurationProbe } = await import('../api/chat');
const { saveProviderOverride, getProviderOverride, getModelHealth } = await import('../api/providerConfig');
const { readUsageLedger } = await import('../api/usageLedger');
const { saveGlobalUsageBudget } = await import('../api/usageBudget');
const config: UnsavedProbeConfig = { providerId: 'oneapi-connection-fixture', baseUrl: 'https://draft.example.test/v1',
  protocol: 'openai', apiKey: 'synthetic-probe-key', headers: { 'X-Group': 'synthetic-header-secret' } };
const success: ChatResult = { text: 'OK', thinking: '', usage: { inputTokens: 2, outputTokens: 1 },
  providerId: config.providerId, model: 'second-model', switched: false, toolCalls: [] };
const requests: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
let protocol = config.protocol;
let mode = 'success';
globalThis.fetch = async (url, init) => {
  requests.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
  if (mode === 'failure') return new Response('synthetic-probe-key synthetic-header-secret ' + encodeURIComponent('synthetic-probe-key'), { status: 401 });
  if (mode === 'network') throw new TypeError('Failed to fetch');
  if (mode === 'done-only') return new Response('data: [DONE]\n\n');
  if (mode === 'conflict' || mode === 'alias' || mode === 'echo') {
    const first = mode === 'echo' ? config.apiKey : 'reported-v1';
    const second = mode === 'conflict' ? 'reported-v2' : first;
    const events = [
      { model: first, choices: [{ delta: { content: 'a' } }] },
      { model: second, choices: [{ delta: { content: 'b' }, finish_reason: 'length' }] },
      { model: second, usage: { prompt_tokens: 3, completion_tokens: 2, prompt_cache_hit_tokens: 1 } },
    ];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n');
  }
  if (mode === 'pending') return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  });
  const frames = protocol === 'responses' ? [
    { type: 'response.output_text.delta', delta: 'OK' },
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 2, output_tokens: 1 } } },
  ] : protocol === 'anthropic' ? [
    { type: 'message_start', message: { usage: { input_tokens: 2 } } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ] : [{ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1 } }];
  return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n');
};
saveProviderOverride(config.providerId, { baseUrl: 'https://saved.example.test/v1', enabled: true,
  models: ['default-model', 'second-model'], flagshipModel: 'default-model',
  pricing: { 'second-model': { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 5 } } });

test('三个协议准确发送行模型及当前草稿请求头，单次最小探活计费且不改默认或健康', async () => {
  const before = JSON.stringify(getProviderOverride(config.providerId));
  const healthBefore = JSON.stringify(getModelHealth(config.providerId, 'second-model'));
  for (protocol of ['openai', 'responses', 'anthropic'] as const) {
    const tester = new ModelConnectionTester({ ...config, protocol });
    const beforeCount = requests.length;
    await tester.test('second-model', ['text']);
    assert.equal(tester.getSnapshot().results.get('second-model')?.status, 'success');
    const receipt = tester.getSnapshot().results.get('second-model')?.evidence;
    assert.equal(receipt?.protocol, protocol);
    assert.equal(receipt?.requestedLimit, 1);
    assert.equal(receipt?.usage?.outputTokens, 1);
    assert.equal(receipt?.events, protocol === 'anthropic' ? 4 : protocol === 'responses' ? 2 : 1);
    assert.equal(tester.getSnapshot().activeModel, undefined);
    assert.equal(requests.length, beforeCount + 1);
    const request = requests.at(-1)!;
    assert.equal(request.body.model, 'second-model');
    assert.equal(request.body[protocol === 'responses' ? 'max_output_tokens' : 'max_tokens'], 1);
    assert.equal(request.body.tools, undefined);
    assert.equal(request.headers.get('x-group'), 'synthetic-header-secret');
    assert.equal(request.headers.get(protocol === 'anthropic' ? 'x-api-key' : 'authorization'),
      protocol === 'anthropic' ? config.apiKey : 'Bearer ' + config.apiKey);
    assert.equal(request.url, config.baseUrl + (protocol === 'responses' ? '/responses' : protocol === 'anthropic' ? '/messages' : '/chat/completions'));
  }
  assert.equal(JSON.stringify(getProviderOverride(config.providerId)), before);
  assert.equal(JSON.stringify(getModelHealth(config.providerId, 'second-model')), healthBefore);
  const entry = readUsageLedger().entries.find(row => row.providerId === config.providerId && row.model === 'second-model');
  assert.equal(entry?.purpose, 'probe');
  assert.equal(entry?.requests, 3);
  assert.equal(entry?.inputTokens, 6);
  assert.equal(entry?.outputTokens, 3);
  assert.ok(entry && entry.cost > 0);
});

test('同名模型跨端点隔离，单独记录上游自报、SSE、超限和缓存用量，不把空流判为连接成功', async () => {
  protocol = 'openai';
  const probe = async (baseUrl: string, model = 'probe-only') => {
    const tester = new ModelConnectionTester({ ...config, baseUrl });
    await tester.test(model, ['text']);
    return tester.getSnapshot().results.get(model)!;
  };
  try {
    mode = 'done-only';
    assert.equal((await probe(config.baseUrl)).status, 'failure');
    mode = 'alias';
    const receipt = (await probe(config.baseUrl)).evidence!;
    assert.equal(receipt.reportedModel, 'reported-v1');
    assert.equal(receipt.events, 3);
    assert.equal(receipt.limitReached, true);
    assert.equal(receipt.usage?.outputTokens, 2);
    assert.equal(receipt.usage?.cacheReadTokens, 1);
    assert.notEqual(receipt.route, (await probe('https://other.example.test/v1')).evidence?.route);
    assert.notEqual(receipt.route, (await probe(config.baseUrl, 'probe-only-latest')).evidence?.route);
    mode = 'conflict';
    assert.equal((await probe(config.baseUrl)).status, 'failure');
    mode = 'echo';
    const safe = await probe(config.baseUrl);
    assert.equal(safe.evidence?.reportedModel, undefined);
    assert.doesNotMatch(JSON.stringify(safe), /synthetic-probe-key|synthetic-header-secret/);
  } finally { mode = 'success'; }
});

test('试跑隐藏回显凭据和不完整用量，单次回报不推断模型上限', () => {
  const tracker = createProbeEvidence(config, config.baseUrl, 'display-model', 1);
  tracker.observe({ model: config.headers!['X-Group'] });
  const sample = tracker.complete({ ...success, usage: { inputTokens: 1, outputTokens: 0, estimated: true } });
  assert.equal(sample.usage, undefined);
  assert.match(probeEvidenceText(sample), /用量未完整回报/);
  assert.doesNotMatch(JSON.stringify([tracker.audit({ providerReceiptId: config.apiKey }), sample]), /synthetic-probe-key|synthetic-header-secret/);
  assert.match(probeEvidenceText({ ...sample, usage: { inputTokens: 10, outputTokens: 2 } }), /超出请求上限/);
});

test('单行失败独立、鉴权详情脱敏、手动重试成功且没有隐式请求', async () => {
  protocol = 'openai'; mode = 'failure';
  const tester = new ModelConnectionTester(config);
  const before = requests.length;
  await tester.test('second-model', ['text']);
  const failed = tester.getSnapshot().results.get('second-model')!;
  assert.equal(failed.status, 'failure');
  assert.equal(failed.failure?.kind, 'credentials');
  assert.doesNotMatch(JSON.stringify(failed), /synthetic-probe-key|synthetic-header-secret/);
  assert.equal(requests.length, before + 1);
  mode = 'success';
  await tester.test('default-model', ['text']);
  assert.equal(tester.getSnapshot().results.get('second-model')?.status, 'failure');
  assert.equal(tester.getSnapshot().results.get('default-model')?.status, 'success');
  await tester.test('second-model', ['text']);
  assert.equal(tester.getSnapshot().results.get('second-model')?.status, 'success');
  assert.equal(requests.length, before + 3);
});

test('在途去重阻止其他行并发，取消及时完成、记为取消而非失败', async () => {
  mode = 'pending';
  const tester = new ModelConnectionTester(config);
  let updates = 0;
  const unsubscribe = tester.subscribe(() => { updates += 1; });
  const before = requests.length;
  const pending = tester.test('second-model', ['text']);
  assert.equal(tester.getSnapshot().activeModel, 'second-model');
  assert.equal(tester.getSnapshot().results.get('second-model')?.status, 'testing');
  await tester.test('default-model', ['text']);
  assert.equal(tester.getSnapshot().results.has('default-model'), false);
  for (let attempt = 0; attempt < 100 && requests.length === before; attempt += 1) await Promise.resolve();
  assert.equal(requests.length, before + 1);
  tester.cancel(); tester.cancel();
  await pending;
  for (let attempt = 0; attempt < 20; attempt += 1) await Promise.resolve();
  assert.ok(readUsageLedger().entries.some(row => row.providerId === config.providerId && row.cancelledRequests > 0));
  assert.equal(tester.getSnapshot().results.get('second-model')?.status, 'cancelled');
  assert.equal(updates, 2);
  unsubscribe(); tester.cancel();
  mode = 'success';
  await tester.test('second-model', ['text']);
  assert.equal(updates, 2);
});

test('30秒截止中断不响应的请求，超时属于可重试失败而非用户取消', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let signal: AbortSignal | undefined;
    const tester = new ModelConnectionTester(config, async (_config, _model, _messages, _tools, activeSignal) => {
      signal = activeSignal;
      return new Promise(() => undefined);
    });
    const pending = tester.test('second-model', ['text']);
    context.mock.timers.tick(30_000);
    await pending;
    assert.equal(signal?.aborted, true);
    assert.equal(tester.getSnapshot().results.get('second-model')?.failure?.kind, 'deadline');
    assert.equal(tester.getSnapshot().activeModel, undefined);
  } finally { context.mock.timers.reset(); }
});

test('生成专用模型不请求，可聊天多模态仍可测试，空ID在本地失败', async () => {
  let calls = 0;
  const tester = new ModelConnectionTester(config, async () => { calls += 1; return success; });
  for (const output of ['image', 'video', 'audio-speech', 'audio-transcription', 'audio-sfx'] as const) {
    await tester.test(output, [output]);
    assert.equal(tester.getSnapshot().results.get(output)?.status, 'unsupported');
  }
  assert.equal(calls, 0);
  await tester.test('native-image-model', ['text', 'image']);
  assert.equal(calls, 1);
  await tester.test(' ', ['text']);
  assert.equal(calls, 1);
  assert.equal(tester.getSnapshot().results.get(' ')?.status, 'failure');
});

test('新配置实例与原配置结果隔离，迟到成功不能覆盖取消', async () => {
  let resolve: (result: ChatResult) => void = () => undefined;
  const first = new ModelConnectionTester(config, () => new Promise(complete => { resolve = complete; }));
  const pending = first.test('second-model', ['text']);
  first.cancel();
  const second = new ModelConnectionTester({ ...config, providerId: 'oneapi-other-group', apiKey: 'synthetic-other' }, async () => success);
  assert.equal(second.getSnapshot().results.size, 0);
  await second.test('second-model', ['text']);
  resolve(success); await pending;
  assert.equal(first.getSnapshot().results.get('second-model')?.status, 'cancelled');
  assert.equal(second.getSnapshot().results.get('second-model')?.status, 'success');
});

test('未保存开发探针的默认512预算及无自定义头保持兼容', async () => {
  protocol = 'openai'; mode = 'success';
  await streamUnsavedConfigurationProbe({ ...config, headers: undefined }, 'second-model', [{ role: 'user', content: 'OK' }], []);
  assert.equal(requests.at(-1)?.body.max_tokens, 512);
  assert.equal(requests.at(-1)?.headers.get('x-group'), null);
  mode = 'failure';
  await assert.rejects(() => streamUnsavedConfigurationProbe({ ...config, headers: undefined }, 'second-model', [{ role: 'user', content: 'OK' }], []), /API_401/);
  const tester = new ModelConnectionTester({ ...config, headers: undefined });
  await tester.test('second-model', ['text']);
  assert.equal(tester.getSnapshot().results.get('second-model')?.failure?.kind, 'credentials');
  mode = 'success';
});

test('无效地址、空密钥以及已取消的请求均不发网络请求', async () => {
  const before = requests.length;
  for (const draft of [{ ...config, baseUrl: 'file:///private' }, { ...config, apiKey: '' }]) {
    const tester = new ModelConnectionTester(draft);
    await tester.test('second-model', ['text']);
    assert.equal(tester.getSnapshot().results.get('second-model')?.status, 'failure');
  }
  const controller = new AbortController(); controller.abort();
  await assert.rejects(() => streamUnsavedConfigurationProbe(config, 'second-model', [], [], controller.signal));
  assert.equal(requests.length, before);
});

test('网络失败不重放、不切供应商，预算为零明确阻断', async () => {
  mode = 'network';
  const before = requests.length;
  const tester = new ModelConnectionTester(config);
  await tester.test('second-model', ['text']);
  assert.equal(requests.length, before + 1);
  assert.equal(tester.getSnapshot().results.get('second-model')?.failure?.kind, 'network');
  await saveGlobalUsageBudget('0', '');
  await tester.test('second-model', ['text']);
  assert.equal(requests.length, before + 1);
  assert.equal(tester.getSnapshot().results.get('second-model')?.failure?.kind, 'budget');
  await saveGlobalUsageBudget('', '');
});

test('模型行脱离测试容器时不暴露无执行者的操作按钮', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ModelConnectionTest } = await import('../components/ModelConnectionTest');
  assert.equal(renderToStaticMarkup(createElement(ModelConnectionTest, { model: 'fixture', types: ['text'], disabled: false })), '');
});
