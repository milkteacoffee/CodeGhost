import assert from 'node:assert/strict';
import type { ChatMessage } from '../api/chat';
import type { ModelCapabilities } from '../api/providerConfig';
import type { ToolDefinition } from '../api/toolSchemas';

const storage = new Map<string, string>();
const credentials: string[] = [];
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: {
  invoke: async (command: string, args: { providerId?: string }) => {
    if (command === 'get_api_key') { credentials.push(args.providerId!); return 'fixture-key'; }
    return null;
  },
} } } });
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { capabilityMismatch, describeRequestNeeds, getModelCapabilities } = await import('../api/providerCapability');
const { saveProviderOverride, saveModelRoutingConfig, getProviderOverride } = await import('../api/providerConfig');
const { persistentStorage } = await import('../api/persistentKv');
const { estimateConversationTokens } = await import('../api/agentContextWindow');
const { streamChatDetailed, formatProviderFailureMessage } = await import('../api/chat');
const { formatFailoverTrace, listFailoverTraces } = await import('../api/providerFailover');
const { getEndpointHealth, endpointKey } = await import('../api/providerHealth');
const text: ChatMessage[] = [{ role: 'user', content: '合成测试内容' }];
const image: ChatMessage[] = [{ role: 'user', content: [
  { type: 'text', text: '合成图片' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
] }];
const tool: ToolDefinition = {
  name: 'fixture', description: '只读合成测试', inputSchema: { type: 'object', properties: {} },
};
const exchange: ChatMessage[] = [{ role: 'assistant', content: '', toolExchange: [{
  call: { id: 'fixture', name: 'fixture', arguments: { text: 'x'.repeat(120) } }, content: 'result', isError: false,
}] }];
const imageNeeds = describeRequestNeeds(image, [tool]);
assert.equal(imageNeeds.vision, true);
assert.equal(imageNeeds.tools, true);
assert.equal(imageNeeds.estimatedTokens, estimateConversationTokens(image) + Math.ceil(JSON.stringify([tool]).length / 4));
assert.deepEqual(describeRequestNeeds([], []), { audio: false, vision: false, tools: false, estimatedTokens: 0 });
assert.equal(describeRequestNeeds(text, []).vision, false);
assert.equal(describeRequestNeeds(text, []).tools, false);
assert.equal(describeRequestNeeds(exchange, []).tools, true);
assert.ok(describeRequestNeeds(exchange, []).estimatedTokens > 30);

const target = (model: string) => ({ providerId: 'deepseek', model });
saveProviderOverride('deepseek', { modelCapabilities: {
  denied: { vision: false, tools: false, contextTokens: 1 },
  allowed: { vision: true, tools: true, contextTokens: imageNeeds.estimatedTokens },
  'fixture-vision': { vision: false },
} });
assert.match(capabilityMismatch(target('denied'), imageNeeds)!, /图片输入.*工具调用.*上下文窗口/);
assert.equal(capabilityMismatch(target('allowed'), imageNeeds), undefined);
assert.equal(capabilityMismatch(target('unknown'), imageNeeds), undefined);
assert.deepEqual(getModelCapabilities(target('qwen-fixture-vl')), { vision: true });
assert.deepEqual(getModelCapabilities(target('invalid-model')), {});
assert.deepEqual(getModelCapabilities(target('__proto__')), {});
assert.equal(getModelCapabilities(target('fixture-vision')).vision, false);
assert.equal(capabilityMismatch(target('denied'), describeRequestNeeds([], [])), undefined);
assert.equal(getProviderOverride('deepseek').modelCapabilities?.allowed.contextTokens, imageNeeds.estimatedTokens);
for (const malformed of [null, [], 'invalid', { vision: 'false', tools: 0, contextTokens: -1 },
  { contextTokens: 0 }, { contextTokens: 1.5 }, { contextTokens: Infinity }, { contextTokens: '4096' }]) {
  saveProviderOverride('deepseek', { modelCapabilities: { malformed: malformed as unknown as ModelCapabilities } });
  assert.equal(capabilityMismatch(target('malformed'), imageNeeds), undefined);
}
saveProviderOverride('parent-fixture', { modelCapabilities: { denied: { vision: false } } });
saveProviderOverride('child-fixture', { parentProviderId: 'parent-fixture' });
assert.equal(capabilityMismatch({ providerId: 'child-fixture', model: 'denied' }, imageNeeds), undefined);

const requests: string[] = [];
let failureCode = 429;
let primarySucceeds = false;
const reset = () => {
  requests.length = 0;
  credentials.length = 0;
  persistentStorage.setItem('codeghost.endpoint-health.v1', '{}');
};
saveProviderOverride('deepseek', { enabled: true, models: ['primary', 'denied', 'available'], modelCapabilities: {
  primary: { vision: false, tools: false, contextTokens: 1 }, denied: { vision: false, tools: false },
} });
saveProviderOverride('qwen', { enabled: true, models: ['cross-denied', 'cross-available'], modelCapabilities: {
  'cross-denied': { vision: false },
} });
const routing = { strategy: 'standard' as const, failoverEnabled: true, providerOrder: ['deepseek', 'qwen'],
  modelOrder: { deepseek: ['primary', 'denied', 'available'], qwen: ['cross-denied', 'cross-available'] } };
saveModelRoutingConfig(routing);
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  if (body.tools?.length) {
    assert.deepEqual(body.tools[0].function, { name: tool.name, description: tool.description, parameters: tool.inputSchema });
  }
  requests.push(body.model);
  if (body.model === 'primary' && !primarySucceeds) {
    return new Response(JSON.stringify({ error: { message: failureCode === 404 ? 'model not found' : 'fixture failure' } }),
      { status: failureCode });
  }
  return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
};
const run = (options = {}, apiKey: string | undefined = 'fixture-key', messages = image, tools = [tool]) =>
  streamChatDetailed('deepseek', 'primary', messages, () => undefined, undefined, tools, apiKey, undefined, undefined,
    { maxAttempts: 1, ...options });
const result = await run();
assert.deepEqual(requests, ['primary', 'available']);
assert.deepEqual(credentials, []);
assert.equal(result.attempts?.[1].skipReason, 'capability');
assert.equal(result.attempts?.[1].requests, 0);
assert.match(result.attempts?.[1].detail ?? '', /图片输入.*工具调用/);
assert.match(formatFailoverTrace(result.attempts!), /该模型不支持本次请求所需能力：明确不支持图片输入/);
assert.equal(getEndpointHealth(endpointKey('deepseek', 'denied')).consecutiveFailures, 0);
assert.match(JSON.stringify(listFailoverTraces()), /明确不支持图片输入/);
reset();
primarySucceeds = true;
await run();
assert.deepEqual(requests, ['primary'], '显式主选模型不得被能力预检拦截');
reset();
await run({ probe: true });
assert.deepEqual(requests, ['primary']);
reset();
primarySucceeds = false;
await assert.rejects(() => run({ singleProvider: true }), /API_429/);
assert.deepEqual(requests, ['primary']);
reset();
failureCode = 401;
await run();
assert.deepEqual(requests, ['primary', 'cross-available']);
assert.deepEqual(credentials, ['qwen'], '不兼容备选不得读取凭据');
reset();
failureCode = 404;
saveProviderOverride('deepseek', { modelCapabilities: { denied: { vision: false }, available: { contextTokens: 1 } } });
await assert.rejects(run, error => {
  assert.match(formatProviderFailureMessage(error, 'fixture'), /图片输入.*上下文窗口.*不跨供应商试探/);
  return true;
});
assert.deepEqual(requests, ['primary']);
assert.deepEqual(credentials, []);
reset();
saveModelRoutingConfig({ ...routing, failoverEnabled: false });
await assert.rejects(run, /API_404/);
assert.deepEqual(requests, ['primary']);
reset();
saveModelRoutingConfig(routing);
saveProviderOverride('qwen', { modelCapabilities: {
  'cross-denied': { vision: false }, 'cross-available': { vision: false },
} });
await assert.rejects(() => run({}, ''), error => {
  assert.match(formatProviderFailureMessage(error, 'fixture'), /图片输入/);
  return true;
});
assert.deepEqual(requests, []);
reset();
failureCode = 429;
await run({}, 'fixture-key', text, []);
assert.deepEqual(requests, ['primary', 'denied'], '无能力需求时允许纯文本备选');
reset();
const controller = new AbortController();
controller.abort();
await assert.rejects(() => streamChatDetailed('deepseek', 'primary', image, () => undefined, controller.signal),
  error => error instanceof Error && error.name === 'AbortError');
assert.deepEqual(requests, []);
console.log('PASS D2 能力需求、未知放行、主选豁免、配置持久化、同站/跨站预检、凭据隔离与取消边界');
