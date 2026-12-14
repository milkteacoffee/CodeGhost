import assert from 'node:assert/strict';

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
const { classifyProviderFailure, recoveryDecision, getEndpointHealth, endpointKey } = await import('../api/providerHealth');
const { failureScope, formatFailoverEvent } = await import('../api/providerFailover');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../api/providerConfig');
const { persistentStorage } = await import('../api/persistentKv');
const { streamChatDetailed, formatProviderFailureMessage } = await import('../api/chat');
for (const message of ['model_not_found', 'unknown model', 'invalid-model', '模型不存在',
  'The model `wrong-name` does not exist', 'Model "absent" not found', 'model is unavailable']) {
  for (const code of [400, 404]) {
    const failure = classifyProviderFailure(new Error(`API_${code}: ${message}`));
    assert.equal(failure.kind, 'model-missing', message);
    assert.equal(failureScope(failure), 'model');
    assert.equal(recoveryDecision(failure, 0), 'model-failover');
  }
}
assert.equal(classifyProviderFailure(new Error('API_400: invalid temperature')).kind, 'request');
assert.equal(classifyProviderFailure(new Error('API_404: route not found')).kind, 'request');
assert.equal(classifyProviderFailure(new Error('API_400: model not found; quota exceeded')).kind, 'quota');
assert.equal(classifyProviderFailure(new Error('API_403: model not found')).kind, 'credentials');
assert.equal(classifyProviderFailure(new Error('API_503: model not found')).kind, 'network');
assert.equal(classifyProviderFailure(new Error('API_404: model not found'), true).kind, 'stream');
saveProviderOverride('deepseek', { enabled: true, models: ['missing', 'available'], flagshipModel: 'missing' });
saveProviderOverride('qwen', { enabled: true, models: ['cross-site'], flagshipModel: 'cross-site' });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'],
  modelOrder: { deepseek: ['missing', 'available'], qwen: ['cross-site'] } });
const requested: string[] = [];
const events: import('../api/providerFailover').ProviderFailoverEvent[] = [];
let failureText = 'The model `missing` does not exist';
let status = 404;
let allMissing = false;
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  requested.push(body.model);
  if (body.model === 'missing' || allMissing) {
    return new Response(JSON.stringify({ error: { message: failureText } }), { status });
  }
  return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
};
const run = (options = {}) => streamChatDetailed('deepseek', 'missing', [{ role: 'user', content: 'fixture' }],
  () => undefined, undefined, [], 'fixture-key', undefined, undefined,
  { onFailover: event => { events.push(event); }, ...options });
const result = await run();
assert.equal(result.providerId, 'deepseek');
assert.equal(result.model, 'available');
assert.deepEqual(requested, ['missing', 'available']);
assert.deepEqual(credentials, [], '同站换模型应沿用密钥，不读取跨站凭据');
assert.equal(events[0]?.reason, 'model-missing');
assert.match(formatFailoverEvent(events[0], value => value), /模型不存在/);
assert.equal(getEndpointHealth('deepseek').consecutiveFailures, 0);
assert.equal(getEndpointHealth(endpointKey('deepseek', 'missing')).lastError?.kind, 'model-missing');

const reset = () => { requested.length = 0; events.length = 0; persistentStorage.setItem('codeghost.endpoint-health.v1', '{}'); };
reset();
allMissing = true;
await assert.rejects(run, error => {
  assert.match(formatProviderFailureMessage(error, 'fixture'), /不跨供应商试探/);
  return true;
});
assert.deepEqual(requested, ['missing', 'available']);
assert.deepEqual(credentials, []);
reset();
await assert.rejects(() => run({ probe: true }), /API_404/);
assert.equal(requested.length, 1, '探活不换模型');
reset();
await assert.rejects(() => run({ singleProvider: true }), /API_404/);
assert.equal(requested.length, 1, '显式单目标调用不能扩权');
reset();
status = 400;
failureText = 'invalid temperature';
await assert.rejects(run, /API_400/);
assert.equal(requested.length, 1, '普通请求错误不得重试');
console.log('PASS 模型缺失仅同站降级、明确分类、模型健康隔离、跨站禁发、探活和单目标权限边界');
