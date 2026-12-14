import assert from 'node:assert/strict';
const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke: async (cmd: string) => cmd === 'get_api_key' ? 'fixture' : null } } } });
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const config = await import('../api/providerConfig');
const { testDevelopmentCapability, assertDevelopmentProbe } = await import('../api/developmentProbe');
config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: {} });
let requests = 0;
let mode = 'valid';
globalThis.fetch = async (url, init) => {
  requests++;
  assert.ok(String(url).includes('deepseek'), '探测不得切换到其他供应商');
  const body = JSON.parse(String(init?.body));
  assert.equal(body.tools.length, 1);
  assert.equal(body.tools[0].function.name, 'codeghost_development_probe');
  const nonce = JSON.parse(body.messages[0].content.match(/nonce ("[^"]+")/)[1]);
  if (mode === 'http') return new Response('refused', { status: 503 });
  if (mode === 'text') return new Response('data: {"choices":[{"delta":{"content":"测试通过，可以写代码"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  const args = { nonce: mode === 'nonce' ? 'wrong' : nonce, code: mode === 'code' ? 'arbitrary code' : 'export const answer = 42;' };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'probe-1', type: 'function', function: {
    name: 'codeghost_development_probe', arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 80, completion_tokens: 30 } }) + '\n\ndata: [DONE]\n\n');
};
assert.match((await testDevelopmentCapability('deepseek', 'test')).hint, /原生工具参数测试/);
for (mode of ['text', 'nonce', 'code']) await assert.rejects(() => testDevelopmentCapability('deepseek', 'test'), /DEVELOPMENT_PROBE_FAILED/);
mode = 'http';
const before = requests;
await assert.rejects(() => testDevelopmentCapability('deepseek', 'test'), /API_503/);
assert.equal(requests - before, 1, '失败探测仅请求一次');
const controller = new AbortController(); controller.abort();
await assert.rejects(() => testDevelopmentCapability('deepseek', 'test', controller.signal));
assert.equal(requests - before, 1, '已取消零请求');
const result = { text: '', thinking: '', providerId: 'deepseek', model: 'test', usage: { inputTokens: 1, outputTokens: 1 }, switched: false,
  toolCalls: [{ id: 'p', name: 'codeghost_development_probe', arguments: { nonce: 'n', code: 'export const answer = 42;' } }] };
assertDevelopmentProbe(result, 'n');
assert.throws(() => assertDevelopmentProbe({ ...result, toolCalls: [...result.toolCalls, ...result.toolCalls] }, 'n'), /DEVELOPMENT_PROBE_FAILED/);
assert.throws(() => assertDevelopmentProbe({ ...result, toolCalls: [{ ...result.toolCalls[0], name: 'write_file' }] }, 'n'), /DEVELOPMENT_PROBE_FAILED/);
console.log('PASS development probe: native arguments, prose rejection, nonce/code validation, no failover, one attempt, cancellation, extra tools rejected');
