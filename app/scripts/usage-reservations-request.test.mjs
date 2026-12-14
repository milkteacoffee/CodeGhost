import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';
const disk = new Map(), local = new Map();
let intercept;
const base = createPersistentKvFixture(async command => command === 'get_api_key' ? 'fixture-only-key' : null, disk);
const invoke = async (command, args) => { if (intercept) await intercept(command, args); return base(command, args); };
Object.assign(globalThis, { localStorage: { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const kv = await import('../src/api/persistentKv.ts');
const budgets = await import('../src/api/usageBudget.ts');
const config = await import('../src/api/providerConfig.ts');
const ledger = await import('../src/api/usageLedger.ts');
const reservations = await import('../src/api/usageReservations.ts');
const stateApi = await import('../src/api/usageReservationState.ts');
const { streamChatDetailed, streamUnsavedConfigurationProbe, testProviderConnection } = await import('../src/api/chat.ts');
const { generationRequest } = await import('../src/api/generation/transport.ts');
const { accountRequestUsage } = await import('../src/api/usageAccounting.ts');
const { TaskUsageBudget, TaskBudgetPaused } = await import('../src/api/taskUsageBudget.ts');
const { listEndpointStats } = await import('../src/api/providerStats.ts');
const prices = { inputPerMillion: 2, outputPerMillion: 6, cacheReadPerMillion: 1, cacheWritePerMillion: 3, currency: 'CNY' };
const messages = [{ role: 'user', content: 'explicit synthetic budget request' }];
let requests, protocol;
const state = () => stateApi.parseUsageReservations(disk.get(stateApi.USAGE_RESERVATIONS_KEY) ?? null);
const failures = () => listEndpointStats().reduce((sum, row) => sum + row.failures, 0);
const run = (options = {}, signal, onDelta = () => {}) => streamChatDetailed('qwen', 'fixture', messages, onDelta, signal, [], 'fixture-only-key', undefined, undefined,
  { singleProvider: true, onRequestCompleted: event => accountRequestUsage(event, 'development'), ...options });
const response = (usage, selected = protocol) => {
  const events = selected === 'anthropic' ? [{ type: 'message_start', message: { ...(usage ? { usage } : {}) } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: '合成回复' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' }]
    : selected === 'responses' ? [{ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '合成回复' }] }], ...(usage ? { usage } : {}) } }]
      : [{ choices: [{ delta: { content: '合成回复' }, finish_reason: 'stop' }], ...(usage ? { usage } : {}) }];
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + (selected === 'openai' ? 'data: [DONE]\n\n' : ''), { headers: { 'content-type': 'text/event-stream' } });
};
const configure = async selected => { protocol = selected; config.saveProviderOverride('qwen', { enabled: true, baseUrl: 'https://fixture.invalid/v1', protocol, models: ['fixture'], pricing: { fixture: prices } }); await kv.flushPersistentKv(); };
const until = async check => { const deadline = Date.now() + 3000; while (!check()) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 5)); } };
beforeEach(async () => {
  requests = 0; intercept = undefined;
  kv.persistentStorage.setItem(budgets.USAGE_BUDGET_KEY, '{"daily":10,"monthly":20}');
  kv.persistentStorage.setItem(ledger.USAGE_LEDGER_KEY, JSON.stringify(ledger.parseUsageLedger(null)));
  kv.persistentStorage.setItem(stateApi.USAGE_RESERVATIONS_KEY, JSON.stringify(stateApi.emptyUsageReservations()));
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
  config.resetProviderFailure('qwen');
  await configure('openai');
  globalThis.fetch = async () => { requests++; return response({ prompt_tokens: 10, completion_tokens: 2 }); };
});
test('实际请求层不同任务同时在途不得双花余额，成功结算回执只记一次', async () => {
  let release;
  globalThis.fetch = async () => { requests++; await new Promise(resolve => { release = resolve; }); return response({ prompt_tokens: 10, completion_tokens: 2 }); };
  const first = run();
  await until(() => requests === 1);
  disk.set(budgets.USAGE_BUDGET_KEY, JSON.stringify({ daily: state().requests[0].reserved * 1.5 }));
  await assert.rejects(() => run(), budgets.UsageBudgetExceeded);
  assert.equal(requests, 1); release();
  const result = await first; await kv.flushPersistentKv();
  assert.equal(result.requestId, state().requests[0].id);
  const saved = ledger.parseUsageLedger(disk.get(ledger.USAGE_LEDGER_KEY));
  assert.equal(saved.entries[0].requests, 1); assert.equal(saved.budgetReceipts.length, 1);
  assert.equal(saved.entries[0].cost, state().requests[0].cost);
});
for (const selected of ['openai', 'anthropic', 'responses']) {
  test(`${selected}成功但没有usage：不能按零费用结算`, async () => {
    await configure(selected); globalThis.fetch = async () => { requests++; return response(undefined); };
    const result = await run();
    assert.equal(result.usage.estimated, true);
    assert.equal(state().requests[0].status, 'uncertain');
    await assert.rejects(() => run(), budgets.UsageBudgetUnavailable); assert.equal(requests, 1);
  });
  test(`${selected}只返回部分usage也保留未确认，明确0则是真实0`, async () => {
    await configure(selected);
    globalThis.fetch = async () => { requests++; return response(selected === 'openai' ? { prompt_tokens: 1 } : { input_tokens: 1 }); };
    assert.equal((await run()).usage.estimated, true);
    await reservations.reconcileUsageReservation(state().requests[0].id, state().requests[0].cost, 'partial-usage-bill', true);
    globalThis.fetch = async () => { requests++; return response(selected === 'openai' ? { prompt_tokens: 0, completion_tokens: 0 } : { input_tokens: 0, output_tokens: 0 }); };
    const result = await run(); assert.notEqual(result.usage.estimated, true); assert.equal(state().requests[1].status, 'settled');
  });
}
test('失败后的自动重试/切换必须被未确认费用阻断，真实失败只计一次', async () => {
  const before = failures();
  globalThis.fetch = async () => { requests++; return new Response('synthetic failure', { status: 503 }); };
  await assert.rejects(() => run({ maxAttempts: 2 }), budgets.UsageBudgetUnavailable);
  assert.equal(requests, 1); assert.equal(failures(), before + 1); assert.equal(state().requests[0].status, 'uncertain');
});
test('实际发送后取消保留原原因与占用，不重复发送或误记供应商故障', async () => {
  const controller = new AbortController(), reason = new DOMException('fixture user stop', 'AbortError');
  const before = failures();
  globalThis.fetch = async (_url, init) => { requests++; return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })); };
  const pending = run({}, controller.signal); await until(() => requests === 1); controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await until(() => state().requests[0].status === 'uncertain');
  await assert.rejects(() => run(), budgets.UsageBudgetUnavailable); assert.equal(requests, 1); assert.equal(failures(), before);
});
test('发送前回调异常释放预约，健康不污染，下一请求可正常执行', async () => {
  const error = new Error('fixture local callback'); const before = failures();
  await assert.rejects(() => run({ onRequest: () => { throw error; } }), actual => actual === error);
  assert.equal(requests, 0); assert.equal(state().requests[0].status, 'released');
  await run(); assert.equal(requests, 1); assert.equal(failures(), before);
});
test('结算落盘异常不重放成功请求，保留未确认占用', async () => {
  intercept = async (command, args) => { if (command === 'persistent_kv_compare_exchange_guarded' && args.key === stateApi.USAGE_RESERVATIONS_KEY && JSON.parse(args.value).requests.some(row => row.status === 'settled')) throw new Error('fixture settlement write failed'); };
  assert.equal((await run()).text, '合成回复');
  assert.equal(requests, 1); assert.equal(state().requests[0].status, 'uncertain');
  await assert.rejects(() => run(), budgets.UsageBudgetUnavailable); assert.equal(requests, 1);
});
test('价格变动不能回写已发请求，使用冻结四价格与倍率', async () => {
  globalThis.fetch = async () => { requests++; config.saveProviderOverride('qwen', { pricing: { fixture: { ...prices, inputPerMillion: 200 } } }); return response({ prompt_tokens: 10, completion_tokens: 2 }); };
  await run(); await kv.flushPersistentKv();
  const expected = 10 * prices.inputPerMillion / 1000000 + 2 * prices.outputPerMillion / 1000000;
  assert.equal(state().requests[0].cost, expected);
  assert.equal(ledger.parseUsageLedger(disk.get(ledger.USAGE_LEDGER_KEY)).entries[0].cost, expected);
});
test('恢复同一任务沿用跨实例已用额度，拒绝续额零网络', async () => {
  globalThis.fetch = async () => { requests++; return response({ prompt_tokens: 1000000, completion_tokens: 1 }); };
  const first = new TaskUsageBudget(1, undefined, 'stable-task'); await run({ taskUsageBudget: first });
  const resumed = new TaskUsageBudget(1, async () => false); resumed.bindContinuation('stable-task');
  await assert.rejects(() => run({ taskUsageBudget: resumed }), TaskBudgetPaused); assert.equal(requests, 1);
  assert.throws(() => resumed.bindContinuation('different-task'));
});
test('独立探活、未保存探测、媒体付费POST不能绕过预算准入', async () => {
  config.saveProviderOverride('qwen', { pricing: {} }); await kv.flushPersistentKv();
  const before = failures();
  await assert.rejects(() => testProviderConnection('qwen', 'fixture'), budgets.UsageBudgetUnavailable);
  await assert.rejects(() => streamUnsavedConfigurationProbe({ providerId: 'qwen', protocol: 'openai', baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-only' }, 'fixture', messages, []), budgets.UsageBudgetUnavailable);
  await assert.rejects(() => generationRequest({ baseUrl: 'https://fixture.invalid', shape: 'openai-images' }, '/images/generations', {}, 'fixture-only', new AbortController().signal), budgets.UsageBudgetUnavailable);
  assert.equal(requests, 0); assert.equal(failures(), before);
});
