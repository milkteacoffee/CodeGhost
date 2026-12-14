import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

const disk = new Map();
const local = new Map();
const base = createPersistentKvFixture(async command => command === 'get_api_key' ? 'fixture-only-key' : null, disk);
let unreadable;
let stalled;
let releaseRead;
const invoke = async (command, args) => {
  if (command === 'persistent_kv_get' && args.key === unreadable) throw new Error('fixture read failed');
  if (command === 'persistent_kv_get' && args.key === stalled) await new Promise(resolve => { releaseRead = resolve; });
  return base(command, args);
};
Object.assign(globalThis, {
  localStorage: { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } },
});
const budget = await import('../src/api/usageBudget.ts');
const kv = await import('../src/api/persistentKv.ts');
const ledger = await import('../src/api/usageLedger.ts');
const chat = await import('../src/api/chat.ts');
const config = await import('../src/api/providerConfig.ts');
const stats = await import('../src/api/providerStats.ts');
const { generationRequest } = await import('../src/api/generation/transport.ts');
const { presentFailure } = await import('../src/api/failurePresentation.ts');
const { presentConfigFailure } = await import('../src/api/configFailurePresentation.ts');
const empty = { entries: [], expiredRequests: 0, omittedRequests: 0 };
let requests = 0;

beforeEach(async () => {
  unreadable = undefined;
  stalled = undefined;
  releaseRead = undefined;
  requests = 0;
  kv.persistentStorage.setItem(budget.USAGE_BUDGET_KEY, '{}');
  kv.persistentStorage.setItem(ledger.USAGE_LEDGER_KEY, JSON.stringify(empty));
  config.saveProviderOverride('qwen', { enabled: true, baseUrl: 'https://fixture.invalid/v1', protocol: 'openai', models: ['fixture'] });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['qwen'], modelOrder: {} });
  config.resetProviderFailure('qwen');
  await kv.flushPersistentKv();
  globalThis.fetch = async () => { requests += 1; throw new Error('fixture unexpected request'); };
});
const run = signal => chat.streamChatDetailed('qwen', 'fixture', [{ role: 'user', content: 'fixture' }], () => {}, signal, [], 'fixture-only-key');
const spent = (cost, now = Date.now()) => ledger.appendUsage(empty, {
  providerId: 'qwen', model: 'fixture', probe: false, outcome: 'success', durationMs: 1,
  usage: { inputTokens: 1_000_000, outputTokens: 0, estimated: false },
}, 'development', undefined, { inputPerMillion: cost, outputPerMillion: 0 }, now);

test('刷新入口存在，不再只看当前JS缓存', () => assert.equal(typeof budget.assertFreshGlobalUsageBudget, 'function'));
for (const scope of ['daily', 'monthly']) {
  test(`另一个实例启用${scope}零额度后，已启动的实例零网络拒绝`, async () => {
    disk.set(budget.USAGE_BUDGET_KEY, JSON.stringify({ [scope]: 0 }));
    budget.assertGlobalUsageBudget();
    const before = stats.listEndpointStats().reduce((sum, row) => sum + row.requests, 0);
    await assert.rejects(() => run(), budget.UsageBudgetExceeded);
    assert.equal(requests, 0);
    assert.equal(stats.listEndpointStats().reduce((sum, row) => sum + row.requests, 0), before);
  });
  test(`另一个实例新增已落盘${scope}用量后必须阻断`, async () => {
    kv.persistentStorage.setItem(budget.USAGE_BUDGET_KEY, JSON.stringify({ [scope]: 2 }));
    await kv.flushPersistentKv();
    disk.set(ledger.USAGE_LEDGER_KEY, JSON.stringify(spent(2)));
    budget.assertGlobalUsageBudget();
    await assert.rejects(() => budget.assertFreshGlobalUsageBudget(), budget.UsageBudgetExceeded);
  });
}
test('另一实例提高或删除额度后，不被旧缓存永久误拦', async () => {
  kv.persistentStorage.setItem(budget.USAGE_BUDGET_KEY, '{"daily":0}');
  await kv.flushPersistentKv();
  disk.set(budget.USAGE_BUDGET_KEY, '{"daily":5}');
  await budget.assertFreshGlobalUsageBudget();
  disk.set(budget.USAGE_BUDGET_KEY, '{}');
  await budget.assertFreshGlobalUsageBudget();
  assert.equal(kv.persistentStorage.getItem(budget.USAGE_BUDGET_KEY), '{}');
});
test('自然日午夜后刷新时间，不将昨日用量计到今日', async () => {
  const midnight = new Date(2026, 9, 29, 0, 0, 1).getTime();
  disk.set(budget.USAGE_BUDGET_KEY, '{"daily":1}');
  disk.set(ledger.USAGE_LEDGER_KEY, JSON.stringify(spent(2, midnight - 2000)));
  await budget.assertFreshGlobalUsageBudget(undefined, midnight);
});
test('重试前再次读取另一实例收紧的预算，不切换供应商绕过', async () => {
  globalThis.fetch = async () => {
    requests += 1;
    disk.set(budget.USAGE_BUDGET_KEY, '{"daily":0}');
    return new Response('fixture', { status: 503 });
  };
  await assert.rejects(() => run(), budget.UsageBudgetExceeded);
  assert.equal(requests, 1);
});
test('独立连接探活也读取最新预算', async () => {
  disk.set(budget.USAGE_BUDGET_KEY, '{"monthly":0}');
  await assert.rejects(() => chat.testProviderConnection('qwen', 'fixture'), budget.UsageBudgetExceeded);
  assert.equal(requests, 0);
});
test('未保存的编程能力探活也读取最新预算', async () => {
  disk.set(budget.USAGE_BUDGET_KEY, '{"daily":0}');
  await assert.rejects(() => chat.streamUnsavedConfigurationProbe({ providerId: 'qwen', baseUrl: 'https://fixture.invalid/v1', protocol: 'openai', apiKey: 'fixture-only-key' }, 'fixture', [], []), budget.UsageBudgetExceeded);
  assert.equal(requests, 0);
});
test('多模态付费POST也读取最新预算', async () => {
  disk.set(budget.USAGE_BUDGET_KEY, '{"monthly":0}');
  await assert.rejects(() => generationRequest({ id: 'fixture', kind: 'image', shape: 'openai-images', baseUrl: 'https://fixture.invalid', models: ['fixture'], enabled: true, verified: false }, '/images/generations', {}, 'fixture-only-key', new AbortController().signal), budget.UsageBudgetExceeded);
  assert.equal(requests, 0);
});
for (const source of ['config-read', 'config-invalid', 'ledger-read', 'ledger-invalid']) {
  test(`${source}失败时保留原文并在零网络下拒绝`, async () => {
    disk.set(budget.USAGE_BUDGET_KEY, '{"daily":1}');
    const key = source.startsWith('config') ? budget.USAGE_BUDGET_KEY : ledger.USAGE_LEDGER_KEY;
    if (source.endsWith('read')) unreadable = key;
    else disk.set(key, '{invalid fixture');
    const previous = disk.get(key);
    const before = stats.listEndpointStats().reduce((sum, row) => sum + row.requests, 0);
    await assert.rejects(() => run(), error => {
      assert.ok(error instanceof budget.UsageBudgetUnavailable);
      assert.equal(presentFailure(error.message).action, 'budget');
      assert.equal(presentConfigFailure(error).kind, 'budget');
      return true;
    });
    assert.equal(requests, 0);
    assert.equal(disk.get(key), previous);
    assert.equal(stats.listEndpointStats().reduce((sum, row) => sum + row.requests, 0), before);
  });
}
test('等待原生读取时取消保留同一原因，迟到读回不会发请求', async () => {
  const controller = new AbortController();
  const reason = new Error('fixture cancel while reading budget');
  stalled = budget.USAGE_BUDGET_KEY;
  const outcome = run(controller.signal);
  const expires = Date.now() + 2000;
  while (!releaseRead && Date.now() < expires) await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof releaseRead, 'function', '必须实际进入异步预算读取');
  controller.abort(reason);
  await assert.rejects(() => outcome, error => error === reason);
  stalled = undefined;
  releaseRead();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 0);
});
