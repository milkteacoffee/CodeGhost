import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';
import { EVENT, PRICING, NOW, fullLedger } from './usage-budget-retention-fixture.mjs';

const disk = new Map();
const local = new Map();
const invoke = createPersistentKvFixture(async command => command === 'get_api_key' ? 'fixture' : null, disk);
Object.assign(globalThis, { localStorage: {
  getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value),
  removeItem: key => local.delete(key),
}, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const kv = await import('../src/api/persistentKv.ts');
const ledger = await import('../src/api/usageLedger.ts');
const budget = await import('../src/api/usageBudget.ts');
const chat = await import('../src/api/chat.ts');
const { generationRequest } = await import('../src/api/generation/transport.ts');
const stats = await import('../src/api/providerStats.ts');
const { presentFailure } = await import('../src/api/failurePresentation.ts');
const { saveModelRoutingConfig } = await import('../src/api/providerConfig.ts');
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: [], modelOrder: {} });
let requests = 0;
globalThis.fetch = async () => {
  requests += 1;
  return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
};
const run = () => chat.streamChatDetailed('deepseek', 'fixture', [{ role: 'user', content: 'test' }],
  () => {}, undefined, [], 'fixture', undefined, undefined, { singleProvider: true });
const media = { id: 'fixture', kind: 'image', shape: 'openai-images', baseUrl: 'https://fixture.invalid',
  models: ['fixture'], enabled: true, verified: false };

beforeEach(async () => {
  await kv.flushPersistentKv();
  disk.set(budget.USAGE_BUDGET_KEY, '{"daily":1}');
  disk.set(ledger.USAGE_LEDGER_KEY, JSON.stringify({ entries: [], omittedRequests: 2, expiredRequests: 0 }));
  requests = 0;
});

for (const [label, operation] of [['开发', run], ['探活', () => chat.testProviderConnection('deepseek', 'fixture')],
  ['媒体POST', () => generationRequest(media, '/images/generations', {}, 'fixture', new AbortController().signal)]]) {
  test(`${label}遇到无法追回的历史金额时零网络拒绝，保持本地预算分类`, async () => {
    const previous = disk.get(ledger.USAGE_LEDGER_KEY);
    const count = stats.listEndpointStats().reduce((sum, row) => sum + row.requests, 0);
    await assert.rejects(operation, error => {
      assert.ok(error instanceof budget.UsageBudgetUnavailable);
      assert.match(error.message, /历史用量明细已淘汰/);
      assert.equal(presentFailure(error.message).action, 'budget');
      return true;
    });
    assert.equal(requests, 0);
    assert.equal(disk.get(ledger.USAGE_LEDGER_KEY), previous);
    assert.equal(stats.listEndpointStats().reduce((sum, row) => sum + row.requests, 0), count);
  });
}

test('同步预算入口同样拒绝历史缺失，不关闭保存入口', async () => {
  await kv.readPersistentItem(budget.USAGE_BUDGET_KEY);
  await kv.readPersistentItem(ledger.USAGE_LEDGER_KEY);
  assert.throws(() => budget.assertGlobalUsageBudget(), /历史用量明细已淘汰/);
  await budget.saveGlobalUsageBudget('', '');
  await run();
  assert.equal(requests, 1, '用户明确取消日月限额后恢复；不删除或重写历史');
  assert.equal(JSON.parse(disk.get(ledger.USAGE_LEDGER_KEY)).omittedRequests, 2);
});

test('完整持久化重读后的压缩费用仍达上限，调高限额保留可用性', async () => {
  disk.set(ledger.USAGE_LEDGER_KEY, JSON.stringify(ledger.appendUsage(fullLedger(), EVENT, 'review', undefined, PRICING, NOW)));
  disk.set(budget.USAGE_BUDGET_KEY, '{"daily":2}');
  await assert.rejects(() => budget.assertFreshGlobalUsageBudget(undefined, NOW), budget.UsageBudgetExceeded);
  disk.set(budget.USAGE_BUDGET_KEY, '{"daily":3}');
  await budget.assertFreshGlobalUsageBudget(undefined, NOW);
  assert.equal(requests, 0);
});

test('历史未知且零预算仍按原有到限合同拒绝', async () => {
  disk.set(budget.USAGE_BUDGET_KEY, '{"monthly":0}');
  await assert.rejects(run, budget.UsageBudgetExceeded);
  assert.equal(requests, 0);
});

test('有限额取消保留原原因，迟到读回不发请求', async () => {
  const controller = new AbortController();
  const reason = new Error('fixture cancellation');
  controller.abort(reason);
  await assert.rejects(() => budget.assertFreshGlobalUsageBudget(controller.signal, NOW), error => error === reason);
  assert.equal(requests, 0);
});

test('没有日月限额时不强制读取缺失账本，也不将未知价格擅自禁用', async () => {
  disk.set(budget.USAGE_BUDGET_KEY, '{}');
  await run();
  assert.equal(requests, 1);
});
