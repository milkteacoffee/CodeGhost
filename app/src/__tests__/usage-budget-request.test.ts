import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke: async (cmd: string) => cmd === 'get_api_key' ? 'fixture' : null } } } });
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { persistentStorage } = await import('../api/persistentKv');
const { USAGE_BUDGET_KEY } = await import('../api/usageBudget');
const { streamChatDetailed, testProviderConnection } = await import('../api/chat');
const { listEndpointStats } = await import('../api/providerStats');
const config = await import('../api/providerConfig');
config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: {} });
let calls = 0;
globalThis.fetch = async () => { calls++; throw Error('不应发出模型请求'); };
const run = () => streamChatDetailed('deepseek', 'test', [{ role: 'user', content: 'fixture' }], () => {}, undefined, [], 'fixture');
for (const budget of [{ daily: 0 }, { monthly: 0 }]) {
  persistentStorage.setItem(USAGE_BUDGET_KEY, JSON.stringify(budget));
  await assert.rejects(run, /预算已达上限/);
  await assert.rejects(() => testProviderConnection('deepseek', 'test'), /预算已达上限/);
}
assert.equal(calls, 0);
const { generationRequest } = await import('../api/generation/transport');
await assert.rejects(() => generationRequest({ id: 'fixture', kind: 'image', label: 'fixture', baseUrl: 'https://example.com',
  shape: 'openai-images', models: ['fixture'], enabled: true, verified: false }, '/images/generations', {}, 'fixture', new AbortController().signal), /预算已达上限/);
assert.equal(calls, 0, '多模态共享付费 POST 入口同样阻断');
assert.equal(listEndpointStats().length, 0, '本地预算拒绝不污染供应商健康统计');
persistentStorage.setItem(USAGE_BUDGET_KEY, '{}');
globalThis.fetch = async () => {
  calls++;
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{"daily":0}');
  return new Response('fixture failure', { status: 503 });
};
await assert.rejects(run, /预算已达上限/);
assert.equal(calls, 1, '重试前重新检查，不能切换供应商绕过');
assert.equal(listEndpointStats().reduce((n, row) => n + row.requests, 0), 1);
console.log('预算请求门禁：开发/探活零网络、重试前复查、拒绝不计供应商故障通过');
const fresh = spawnSync(process.execPath, ['--import', 'tsx', '--test', 'scripts/usage-budget-fresh.test.mjs'], { encoding: 'utf8', timeout: 30_000 });
assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
console.log('跨进程预算刷新16项专项通过（独立存储上下文）');
const retention = spawnSync(process.execPath, ['--import', 'tsx', '--test',
  'scripts/usage-budget-retention.test.mjs', 'scripts/usage-budget-retention-storage.test.mjs',
  'scripts/usage-budget-history-request.test.mjs', 'scripts/usage-budget-history-ui.test.mjs'],
{ encoding: 'utf8', timeout: 30_000 });
assert.equal(retention.status, 0, retention.stdout + retention.stderr);
console.log(retention.stdout);
