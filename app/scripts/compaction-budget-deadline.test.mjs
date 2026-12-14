import test, { beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

const local = new Map();
const invoke = createPersistentKvFixture(async command => command === 'get_api_key' ? 'fixture-only-key' : null);
Object.assign(globalThis, {
  localStorage: {
    getItem: key => local.get(key) ?? null,
    setItem: (key, value) => local.set(key, value),
    removeItem: key => local.delete(key),
  },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } },
});
const { TaskUsageBudget, TaskBudgetPaused } = await import('../src/api/taskUsageBudget.ts');
const { persistentStorage, flushPersistentKv } = await import('../src/api/persistentKv.ts');
const { USAGE_BUDGET_KEY } = await import('../src/api/usageBudget.ts');
const { USAGE_LEDGER_KEY, readUsageLedger } = await import('../src/api/usageLedger.ts');
const config = await import('../src/api/providerConfig.ts');
const { summarizeContext } = await import('../src/api/contextSummary.ts');
const { runBigCompaction } = await import('../src/api/sessionMemory.ts');
const { compactSessionMessages } = await import('../src/api/sessionCompact.ts');
const { listEndpointStats } = await import('../src/api/providerStats.ts');
const deferred = () => {
  let resolve;
  const promise = new Promise(accept => { resolve = accept; });
  return { promise, resolve };
};
const until = async predicate => {
  for (let turns = 0; turns < 100; turns += 1) {
    if (predicate()) return;
    await nextTurn();
  }
  assert.fail('显式HTTP/KV夹具未达到预期状态');
};
const failures = () => listEndpointStats().reduce((total, entry) => total + entry.failures, 0);
const summary = { role: 'user', content: '摘要'.repeat(500) };
const context = { messages: [summary], summary, dropped: [{ role: 'user', content: '原始证据' }] };
let parent;
let approvals;
let transports;
let result;
let failMain;

beforeEach(async () => {
  approvals = [];
  transports = [];
  result = undefined;
  failMain = false;
  parent = new AbortController();
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{}');
  persistentStorage.setItem(USAGE_LEDGER_KEY, JSON.stringify({ entries: [], expiredRequests: 0, omittedRequests: 0 }));
  config.saveProviderOverride('qwen', { enabled: true, baseUrl: 'https://fixture.invalid/v1', protocol: 'openai',
    models: ['fixture'], pricing: { fixture: { inputPerMillion: 1000, outputPerMillion: 1000 } } });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['qwen'], modelOrder: {},
    cheapModel: { providerId: 'qwen', model: 'fixture' } });
  config.resetProviderFailure('qwen');
  persistentStorage.setItem('codeghost.endpoint-health.v1', JSON.stringify({ qwen: { status: 'half-open' } }));
  await flushPersistentKv();
  globalThis.fetch = async (_url, init) => {
    const transport = { signal: init.signal };
    if (failMain && transports.length > 0) {
      transports.push(transport);
      return new Response('fixture rate limit', { status: 429, headers: { 'retry-after': '1' } });
    }
    const body = new ReadableStream({ start(controller) {
      transport.finish = () => {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"fixture"},"finish_reason":"stop"}],' +
          '"usage":{"prompt_tokens":500,"completion_tokens":500}}\n\ndata: [DONE]\n\n'));
        controller.close();
      };
      init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true });
    } });
    transports.push(transport);
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
});
afterEach(async () => {
  parent.abort(new DOMException('fixture cleanup', 'AbortError'));
  approvals.forEach(gate => gate.resolve(true));
  if (result) await result.pending;
  await nextTurn();
  mock.timers.reset();
  await flushPersistentKv();
});

function start(purpose, timeoutMs = 100) {
  const taskUsageBudget = new TaskUsageBudget(0, () => {
    const gate = deferred();
    approvals.push(gate);
    return gate.promise;
  });
  const statuses = [];
  const options = { providerId: 'qwen', model: 'fixture', apiKey: 'fixture-only-key',
    taskUsageBudget, signal: parent.signal, timeoutMs, onUsage: () => assert.fail('不得成功整理'),
    onStatus: status => statuses.push(status) };
  const pending = purpose === 'summary' ? summarizeContext(context, options)
    : purpose === 'memory' ? runBigCompaction(undefined, ['原始证据'], options)
      : compactSessionMessages(Array.from({ length: 8 }, () => ({ t: 'user', text: '原始证据' })), options);
  result = { settled: false, statuses };
  result.pending = pending.then(value => Object.assign(result, { settled: true, value }),
    error => Object.assign(result, { settled: true, error }));
}

async function reachSecondApproval(purpose) {
  start(purpose);
  await until(() => approvals.length === 1);
  mock.timers.tick(500);
  assert.equal(result.settled, false, '自动整理的首次预算等待不消耗传输时间');
  approvals[0].resolve(true);
  await until(() => transports.length === 1);
  mock.timers.tick(30);
  transports[0].finish();
  await until(() => approvals.length === 2);
  mock.timers.tick(500);
  assert.equal(result.settled, false, '探活后再次等待预算不消耗剩余时间');
  assert.equal(transports.length, 1);
}

for (const purpose of ['summary', 'memory']) {
  test(purpose + '兼容仅调用beforeRequest的请求实现，等待仍可暂停且异常可见降级', async () => {
    const taskUsageBudget = new TaskUsageBudget(0, () => {
      const gate = deferred();
      approvals.push(gate);
      return gate.promise;
    });
    const options = { providerId: 'qwen', model: 'fixture', taskUsageBudget, timeoutMs: 100,
      signal: parent.signal, onUsage: () => assert.fail('不得成功整理') };
    const request = async (...args) => {
      await args[9].taskUsageBudget.beforeRequest(args[4]);
      throw new Error('fixture legacy request failure');
    };
    const pending = purpose === 'summary' ? summarizeContext(context, options, request)
      : runBigCompaction(undefined, ['原始证据'], options, request);
    result = { settled: false };
    result.pending = pending.then(value => Object.assign(result, { settled: true, value }),
      error => Object.assign(result, { settled: true, error }));
    await until(() => approvals.length === 1);
    mock.timers.tick(500);
    assert.equal(result.settled, false);
    approvals[0].resolve(true);
    await until(() => result.settled);
    assert.equal(result.error, undefined);
    assert.equal(purpose === 'summary' ? result.value === context : result.value.degraded, true);
    assert.equal(transports.length, 0, '此项使用显式请求注入，不产生HTTP');
  });

  test(purpose + '探活消耗30ms，两次预算等待后主请求仅余70ms', async () => {
    const before = failures();
    await reachSecondApproval(purpose);
    approvals[1].resolve(true);
    await until(() => transports.length === 2);
    mock.timers.tick(69);
    await nextTurn();
    assert.equal(result.settled, false);
    mock.timers.tick(1);
    await until(() => result.settled);
    assert.equal(result.error, undefined);
    assert.equal(purpose === 'summary' ? result.value === context : result.value.degraded, true);
    assert.deepEqual(result.statuses, ['started', 'fallback']);
    assert.equal(transports[1].signal.aborted, true);
    assert.equal(transports[1].signal.reason.name, 'TimeoutError');
    assert.equal(transports[1].signal.reason.message, purpose === 'summary' ? 'Summary timeout' : 'Big compaction timeout');
    assert.equal(transports.length, 2, '禁止隐式重发');
    assert.equal(failures(), before, '本地时限不是供应商故障');
    await nextTurn();
    const entries = readUsageLedger().entries;
    assert.equal(entries.reduce((total, entry) => total + entry.requests, 0), 2);
    assert.equal(entries.reduce((total, entry) => total + entry.cancelledRequests, 0), 1);
    assert.equal(entries.reduce((total, entry) => total + entry.failures, 0), 0);
    assert.equal(entries.find(entry => entry.purpose === 'probe')?.requests, 1);
  });

  test(purpose + '再次预算等待期间父取消保留原原因，迟到允许不发送', async () => {
    const before = failures();
    await reachSecondApproval(purpose);
    const reason = new DOMException('fixture user stop', 'AbortError');
    parent.abort(reason);
    await until(() => result.settled);
    assert.equal(result.error, reason);
    approvals[1].resolve(true);
    await nextTurn();
    mock.timers.tick(1000);
    assert.equal(transports.length, 1);
    assert.equal(failures(), before);
  });

  test(purpose + '第二次预算拒绝不发送、不误记供应商失败', async () => {
    const before = failures();
    await reachSecondApproval(purpose);
    approvals[1].resolve(false);
    await until(() => result.settled);
    if (purpose === 'summary') assert.ok(result.error instanceof TaskBudgetPaused);
    else assert.equal(result.value.degraded, true);
    mock.timers.tick(1000);
    assert.equal(transports.length, 1);
    assert.equal(failures(), before);
  });

  test(purpose + '重试退避超过整理真实余额时立即降级，不重新获得完整时限', async () => {
    start(purpose, 2000);
    await until(() => approvals.length === 1);
    approvals[0].resolve(true);
    await until(() => transports.length === 1);
    mock.timers.tick(1500);
    transports[0].finish();
    await until(() => approvals.length === 2);
    mock.timers.tick(5000);
    assert.equal(result.settled, false);
    failMain = true;
    approvals[1].resolve(true);
    await until(() => result.settled);
    assert.equal(result.error, undefined);
    assert.equal(purpose === 'summary' ? result.value === context : result.value.degraded, true);
    assert.deepEqual(result.statuses, ['started', 'fallback']);
    assert.equal(transports.length, 2);
    assert.equal(approvals.length, 2, '不足以退避时不进入下一次预算确认');
  });
}

test('手动整理继续遵守独立100ms总时限，预算等待不暂停它', async () => {
  start('manual');
  await until(() => approvals.length === 1);
  mock.timers.tick(100);
  await until(() => result.settled);
  assert.match(String(result.error), /整理超时，已保留原始会话/);
  assert.equal(transports.length, 0);
  approvals[0].resolve(true);
  await nextTurn();
  assert.equal(transports.length, 0);
});
