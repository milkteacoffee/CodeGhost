import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
(globalThis as any).window = {
  __CODEGHOST_TEST__: true,
  __TAURI__: { core: { invoke: async (command: string, args: { providerId?: string }) => command === 'get_api_key' && args.providerId ? `key-${args.providerId}` : null } },
};

const requested: string[] = [];
let deepseekMode: 'fail' | 'success' = 'fail';
(globalThis as any).fetch = async (input: string) => {
  requested.push(input);
  if (input.includes('api.deepseek.com') && deepseekMode === 'fail') {
    return new Response(JSON.stringify({ error: { message: 'temporary unavailable' } }), { status: 503 });
  }
  return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const config = await import('../api/providerConfig');
config.saveProviderOverride('deepseek', { enabled: true, models: ['cheap-a', 'cheap-b'], flagshipModel: 'cheap-a', failureCount: 0 });
config.saveProviderOverride('qwen', { enabled: true, models: ['backup-first', 'backup-second'], flagshipModel: 'backup-second' });
config.saveModelRoutingConfig({
  failoverEnabled: true,
  providerOrder: ['deepseek', 'qwen'],
  modelOrder: { deepseek: ['cheap-b', 'cheap-a'], qwen: ['backup-first', 'backup-second'] },
  strategy: 'standard',
});

// 队列已从「每站只取队首模型」改为「同站先按模型优先级逐个降级，再轮到下一站」。
// 因此 deepseek 的 cheap-b 与 qwen 的 backup-second 也进入候选，但真正发不发请求由故障作用域决定。
assert.deepEqual(config.buildFailoverCandidates('deepseek', 'cheap-a'), [
  { providerId: 'deepseek', model: 'cheap-a' },
  { providerId: 'deepseek', model: 'cheap-b' },
  { providerId: 'qwen', model: 'backup-first' },
  { providerId: 'qwen', model: 'backup-second' },
]);

const { streamChatDetailed } = await import('../api/chat');
const switched = await streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'test' }], () => undefined, undefined, [], 'key-deepseek');
assert.equal(switched.providerId, 'qwen');
assert.equal(switched.model, 'backup-first');
assert.equal(switched.switched, true);
assert.equal(config.getFailureCount('deepseek'), 3);
// 503 是网关级故障：同站的 cheap-b 必须被跳过，而不是再为同一个故障付一次请求。
assert.equal(requested.filter(url => url.includes('api.deepseek.com')).length, 3, '供应商级故障不逐个模型试探');
assert.deepEqual(switched.attempts?.map(item => [item.providerId, item.model, item.outcome, item.skipReason]), [
  ['deepseek', 'cheap-a', 'failed', undefined],
  ['deepseek', 'cheap-b', 'skipped', 'provider-locked'],
  ['qwen', 'backup-first', 'success', undefined],
]);

requested.length = 0;
config.saveProviderOverride('deepseek', { balance: 0, failureCount: 0 });
const skipped = await streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'test' }], () => undefined, undefined, [], 'key-deepseek');
assert.equal(skipped.providerId, 'qwen');
assert.equal(requested.some(url => url.includes('api.deepseek.com')), false, '余额为零的供应商不得继续请求');

requested.length = 0;
deepseekMode = 'success';
config.saveModelRoutingConfig({ failoverEnabled: false, providerOrder: ['deepseek', 'qwen'], modelOrder: {}, strategy: 'standard' });
config.saveProviderOverride('deepseek', { balance: undefined, failureCount: 5 });
config.resetProviderFailure('deepseek');
const explicitOnly = await streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'test' }], () => undefined, undefined, [], 'key-deepseek');
assert.equal(explicitOnly.providerId, 'deepseek', '未授权跨供应商路由时仍只请求用户当前选择');

config.saveModelRoutingConfig({ failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: { qwen: ['backup-first'] }, strategy: 'standard' });
const resetProviderHealth = config.resetProviderFailure;
const successFetch = globalThis.fetch;
for (const status of [401, 402, 429, 503]) {
  resetProviderHealth('deepseek'); resetProviderHealth('qwen');
  config.saveProviderOverride('deepseek', { balance: undefined, failureCount: 0 });
  let primaryRequests = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('api.deepseek.com')) {
      primaryRequests += 1;
      return new Response('unavailable', { status, headers: { 'retry-after': '30' } });
    }
    return successFetch(url, init);
  };
  const fallback = await streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], 'fixture', undefined, undefined, { maxAttempts: 1 });
  assert.equal(fallback.providerId, 'qwen');
  assert.equal(primaryRequests, 1, `${status} 在单次预算后直接切换`);
}
globalThis.fetch = successFetch;
resetProviderHealth('deepseek'); resetProviderHealth('qwen');
config.saveProviderOverride('deepseek', { balance: undefined, failureCount: 0 });
const originalInvoke = (globalThis as any).window.__TAURI__.core.invoke;
(globalThis as any).window.__TAURI__.core.invoke = async (command: string, args: { providerId?: string }) => {
  if (command === 'get_api_key' && args.providerId === 'deepseek') throw new Error('credential backend unavailable');
  return originalInvoke(command, args);
};
const credentialFallback = await streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'x' }], () => undefined);
assert.equal(credentialFallback.providerId, 'qwen', '主密钥读取失败仍尝试已授权候选');
assert.equal(config.getFailureCount('deepseek'), 0, '凭据存储错误不记供应商网络失败');
config.saveModelRoutingConfig({ failoverEnabled: false, providerOrder: ['deepseek', 'qwen'], modelOrder: {}, strategy: 'standard' });
await assert.rejects(() => streamChatDetailed('deepseek', 'cheap-a', [], () => undefined), /credential backend unavailable/, '关闭授权不可越过主供应商');
config.saveModelRoutingConfig({ failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: {}, strategy: 'standard' });
const cancel = new AbortController();
(globalThis as any).window.__TAURI__.core.invoke = async (command: string, args: { providerId?: string }) => {
  if (command === 'get_api_key') cancel.abort();
  return originalInvoke(command, args);
};
const requestsBeforeCancel = requested.length;
await assert.rejects(() => streamChatDetailed('deepseek', 'cheap-a', [], () => undefined, cancel.signal), { name: 'AbortError' });
assert.equal(requested.length, requestsBeforeCancel, '读取密钥期间取消后不发送请求');
(globalThis as any).window.__TAURI__.core.invoke = originalInvoke;
console.log('供应商切换：503重试、额度、鉴权、限流、密钥读取错误与授权边界通过');
