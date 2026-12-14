import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
(globalThis as any).window = {
  __CODEGHOST_TEST__: true,
  __TAURI__: { core: { invoke: async () => null } },
};

const requestedUrls: string[] = [];
let responseMode: 'success' | 'auth-error' | 'transport-error' = 'success';
(globalThis as any).fetch = async (input: string, init: RequestInit) => {
  requestedUrls.push(input);
  assert.match(String((init.headers as Record<string, string>).Authorization), /^Bearer /);
  if (responseMode === 'transport-error') {
    throw new TypeError('error sending request for url (https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions)');
  }
  if (responseMode === 'auth-error') {
    return new Response(JSON.stringify({ code: 'InvalidApiKey', message: 'No API-key provided.' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { formatProviderFailureMessage, streamChatDetailed } = await import('../api/chat');

await streamChatDetailed(
  'qwen',
  'qwen3.7-plus',
  [{ role: 'user', content: 'test' }],
  () => undefined,
  undefined,
  [],
  'sk-sp-test',
);
assert.equal(requestedUrls.at(-1), 'https://coding.dashscope.aliyuncs.com/v1/chat/completions');

const { saveProviderOverride, resetProviderFailure } = await import('../api/providerConfig');
const workspaceBase = 'https://ws-g8ra7kulh3zt0a6v.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
saveProviderOverride('qwen', { baseUrl: workspaceBase });
await streamChatDetailed(
  'qwen',
  'qwen3.7-plus',
  [{ role: 'user', content: 'test' }],
  () => undefined,
  undefined,
  [],
  'sk-ws-test',
);
assert.equal(requestedUrls.at(-1), `${workspaceBase}/chat/completions`);

responseMode = 'auth-error';
const beforeError = requestedUrls.length;
await assert.rejects(
  streamChatDetailed(
    'qwen',
    'qwen3.7-plus',
    [{ role: 'user', content: 'test' }],
    () => undefined,
    undefined,
    [],
    'invalid-key',
  ),
  (error: Error) => error.message === 'API_401: No API-key provided.',
);
assert.equal(requestedUrls.length, beforeError + 1, '鉴权失败不应自动重试并重复计费');

const providerFailure = formatProviderFailureMessage(
  new Error('API_401: Invalid API-key provided.'),
  'Qwen',
);
assert.match(providerFailure, /HTTP 401/);
assert.match(providerFailure, /CodeGhost/);

const transportFailure = formatProviderFailureMessage(
  new Error('TRANSPORT_TLS: unexpected EOF during handshake'),
  'Qwen',
);
assert.match(transportFailure, /TLS/);

responseMode = 'transport-error';
resetProviderFailure('qwen');
const beforeTransportError = requestedUrls.length;
await assert.rejects(
  streamChatDetailed(
    'qwen',
    'qwen3.7-plus',
    [{ role: 'user', content: 'test' }],
    () => undefined,
    undefined,
    [],
    'sk-ws-test',
  ),
  (error: Error) => error.message.startsWith('TRANSPORT_NETWORK:'),
);
assert.equal(requestedUrls.length, beforeTransportError + 3, '传输失败最多重试两次，且不应伪装成供应商 HTTP 错误');

console.log('百炼套餐端点、传输错误分类与官方错误透传测试通过');
