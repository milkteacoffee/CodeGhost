import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';
import { isolateLocalBudgetAdmission } from '../src/__tests__/local-budget-fixture.ts';
isolateLocalBudgetAdmission();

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
const { USAGE_BUDGET_KEY, UsageBudgetExceeded } = await import('../src/api/usageBudget.ts');
const { USAGE_LEDGER_KEY } = await import('../src/api/usageLedger.ts');
const config = await import('../src/api/providerConfig.ts');
const { streamChatDetailed, testProviderConnection } = await import('../src/api/chat.ts');
const { listEndpointStats } = await import('../src/api/providerStats.ts');
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
};
const watch = promise => {
  const state = { settled: false, error: undefined, value: undefined };
  state.result = promise.then(value => { Object.assign(state, { settled: true, value }); }, error => {
    Object.assign(state, { settled: true, error });
  });
  return state;
};
const until = async predicate => {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, '等待显式合成请求超时');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};
const run = (budget, options = {}) => streamChatDetailed('qwen', 'fixture', [{ role: 'user', content: 'fixture' }],
  options.onDelta ?? (() => {}), options.signal, [], 'fixture-only-key', undefined, undefined,
  { singleProvider: true, maxAttempts: 1, ...options, taskUsageBudget: budget });
const successResponse = () => new Response('data: {"choices":[{"delta":{"content":"fixture"},"finish_reason":"stop"}],' +
  '"usage":{"prompt_tokens":500,"completion_tokens":500}}\n\ndata: [DONE]\n\n',
{ headers: { 'content-type': 'text/event-stream' } });
const failures = () => listEndpointStats().reduce((total, entry) => total + entry.failures, 0);
let requests;
let transports;

beforeEach(async () => {
  requests = 0;
  transports = [];
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{}');
  persistentStorage.setItem(USAGE_LEDGER_KEY, JSON.stringify({ entries: [], expiredRequests: 0, omittedRequests: 0 }));
  config.saveProviderOverride('qwen', { enabled: true, baseUrl: 'https://fixture.invalid/v1', protocol: 'openai',
    models: ['fixture'], pricing: { fixture: { inputPerMillion: 1000, outputPerMillion: 1000 } },
  });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['qwen'], modelOrder: {} });
  config.resetProviderFailure('qwen');
  await flushPersistentKv();
  globalThis.fetch = async () => {
    requests += 1;
    const transport = deferred();
    transports.push(transport);
    await transport.promise;
    return successResponse();
  };
});

for (const approved of [false, true]) {
  test('有限任务等待前一请求结算后重新检查额度：续额' + approved, async () => {
    const notices = [];
    const budget = new TaskUsageBudget(1, async notice => { notices.push(notice); return approved; });
    const first = watch(run(budget));
    await until(() => requests === 1);
    const second = watch(run(budget));
    try {
      await nextTurn();
      await nextTurn();
      assert.equal(requests, 1, '首请求未结算时不得再发送');
      assert.equal(second.settled, false);
      assert.equal(notices.length, 0);
      transports[0].resolve();
      await first.result;
      assert.equal(first.error, undefined);
      if (approved) {
        await until(() => requests === 2);
        transports[1].resolve();
      }
      await second.result;
      assert.deepEqual(notices, [{ spent: 1, limit: 1, unpriced: 0, increment: 1 }]);
      assert.equal(requests, approved ? 2 : 1);
      if (approved) {
        assert.equal(second.error, undefined);
        assert.equal(budget.snapshot().spent, 2);
      } else {
        assert.ok(second.error instanceof TaskBudgetPaused);
      }
    } finally {
      globalThis.fetch = async () => successResponse();
      transports.forEach(transport => transport.resolve());
      await Promise.all([first.result, second.result]);
    }
  });
}

async function finish(calls) {
  globalThis.fetch = async () => successResponse();
  transports.forEach(transport => transport.resolve());
  await Promise.all(calls.map(call => call.result));
}

test('零额度每次单独审批，排队准入后不得重复询问', async () => {
  let prompts = 0;
  const budget = new TaskUsageBudget(0, async () => { prompts += 1; return true; });
  const first = watch(run(budget));
  await until(() => requests === 1);
  const second = watch(run(budget));
  try {
    await until(() => prompts === 2);
    assert.equal(requests, 1);
    transports[0].resolve();
    await until(() => requests === 2);
    assert.equal(prompts, 2);
    transports[1].resolve();
    await Promise.all([first.result, second.result]);
    assert.equal(first.error, undefined);
    assert.equal(second.error, undefined);
  } finally { await finish([first, second]); }
});

for (const separate of [false, true]) {
  test(separate ? '不同有限任务预算不互相阻塞' : '无限额的同一任务保持模型并发', async () => {
    const budgets = separate ? [new TaskUsageBudget(1), new TaskUsageBudget(1)] : [new TaskUsageBudget(undefined)];
    const calls = [watch(run(budgets[0])), watch(run(budgets[1] ?? budgets[0]))];
    try {
      await until(() => requests === 2);
      transports.forEach(transport => transport.resolve());
      await Promise.all(calls.map(call => call.result));
      calls.forEach(call => assert.equal(call.error, undefined));
    } finally { await finish(calls); }
  });
}

test('排队取消零发送、不计供应商失败，后续请求可继续', async () => {
  const before = failures();
  const budget = new TaskUsageBudget(10);
  const controller = new AbortController();
  const first = watch(run(budget));
  await until(() => requests === 1);
  const second = watch(run(budget, { signal: controller.signal }));
  let fresh;
  try {
    await nextTurn();
    controller.abort(new DOMException('fixture queued timeout', 'TimeoutError'));
    await second.result;
    assert.equal(second.error, controller.signal.reason);
    assert.equal(requests, 1);
    transports[0].resolve();
    await first.result;
    fresh = watch(run(budget));
    await until(() => requests === 2);
    transports[1].resolve();
    await fresh.result;
    assert.equal(fresh.error, undefined);
    assert.equal(failures(), before);
  } finally { await finish([first, second, fresh].filter(Boolean)); }
});

test('活动取消不因外层提前返回而释放，须等传输收尾与取消观察', async () => {
  const before = failures();
  const observed = [];
  const budget = new TaskUsageBudget(10);
  const controller = new AbortController();
  const first = watch(run(budget, { signal: controller.signal, onRequestCompleted: event => observed.push(event) }));
  await until(() => requests === 1);
  const second = watch(run(budget, { onRequest: () => assert.equal(observed[0]?.outcome, 'cancelled') }));
  try {
    await nextTurn();
    controller.abort('fixture active cancellation');
    await first.result;
    assert.equal(first.error, controller.signal.reason);
    await nextTurn();
    assert.equal(requests, 1, '不配合取消的合成传输仍收尾前不能放行下一请求');
    assert.equal(observed.length, 1, '取消立即记录已发送请求，不能因传输迟到而漏记用量');
    assert.equal(observed[0].outcome, 'cancelled');
    transports[0].resolve();
    await until(() => requests === 2);
    assert.equal(observed.length, 1);
    transports[1].resolve();
    await second.result;
    assert.equal(second.error, undefined);
    assert.equal(failures(), before);
  } finally { await finish([first, second]); }
});

test('排队后重读日预算，本地拒绝也会释放准入器', async () => {
  const before = failures();
  const budget = new TaskUsageBudget(10);
  const first = watch(run(budget));
  await until(() => requests === 1);
  const second = watch(run(budget));
  let fresh;
  try {
    await nextTurn();
    persistentStorage.setItem(USAGE_BUDGET_KEY, '{"daily":0}');
    await flushPersistentKv();
    transports[0].resolve();
    await Promise.all([first.result, second.result]);
    assert.equal(first.error, undefined);
    assert.ok(second.error instanceof UsageBudgetExceeded);
    assert.equal(requests, 1);
    persistentStorage.setItem(USAGE_BUDGET_KEY, '{}');
    await flushPersistentKv();
    fresh = watch(run(budget));
    await until(() => requests === 2);
    transports[1].resolve();
    await fresh.result;
    assert.equal(fresh.error, undefined);
    assert.equal(failures(), before);
  } finally { await finish([first, second, fresh].filter(Boolean)); }
});

for (const callback of ['onRequest', 'onDelta', 'onRequestCompleted']) {
  test(callback + '抛错后不污染健康、不锁死同任务后续请求', async () => {
    const before = failures();
    const budget = new TaskUsageBudget(10);
    const reason = new Error('fixture local callback failure');
    const first = watch(run(budget, { [callback]: () => { throw reason; } }));
    let second;
    try {
      if (callback !== 'onRequest') {
        await until(() => requests === 1);
        transports[0].resolve();
      }
      await first.result;
      assert.equal(first.error, callback === 'onRequestCompleted' ? undefined : reason);
      const nextRequest = requests + 1;
      second = watch(run(budget));
      await until(() => requests === nextRequest);
      transports.at(-1).resolve();
      await second.result;
      assert.equal(second.error, undefined);
      assert.equal(failures(), before);
    } finally { await finish([first, second].filter(Boolean)); }
  });
}

test('HTTP失败释放后允许同任务后续请求，并真实计失败一次', async () => {
  const before = failures();
  const budget = new TaskUsageBudget(10);
  globalThis.fetch = async () => { requests += 1; return new Response('fixture failure', { status: 503 }); };
  await assert.rejects(run(budget));
  globalThis.fetch = async () => { requests += 1; return successResponse(); };
  await run(budget);
  assert.equal(requests, 2);
  assert.equal(failures(), before + 1);
});

test('重试退避不占准入器，重试本身重新排队准入', async () => {
  const budget = new TaskUsageBudget(10);
  const waiting = deferred();
  globalThis.fetch = async () => {
    requests += 1;
    return requests === 1 ? new Response('fixture rate limit', { status: 429 }) : successResponse();
  };
  const first = watch(run(budget, { maxAttempts: 2,
    onRetryWait: event => { if (event.phase === 'waiting') { waiting.resolve(); } } }));
  try {
    await waiting.promise;
    const second = await run(budget);
    assert.equal(second.text, 'fixture');
    assert.equal(first.settled, false, '同任务幸存请求无需等待另一个调用的退避');
    assert.equal(requests, 2);
    await first.result;
    assert.equal(first.error, undefined);
    assert.equal(requests, 3);
    assert.equal(budget.snapshot().spent, 2);
  } finally { await finish([first]); }
});

test('独立连接测试不能绕过同任务已有请求的结算', async () => {
  const budget = new TaskUsageBudget(1);
  const first = watch(run(budget));
  await until(() => requests === 1);
  let probes = 0;
  const second = watch(testProviderConnection('qwen', 'fixture', undefined, () => { probes += 1; }, () => {}, budget));
  try {
    await nextTurn();
    await nextTurn();
    assert.equal(requests, 1);
    transports[0].resolve();
    await Promise.all([first.result, second.result]);
    assert.ok(second.error instanceof TaskBudgetPaused);
    assert.equal(probes, 0);
    assert.equal(requests, 1);
  } finally { await finish([first, second]); }
});

test('半开恢复探活也用同一准入器，探活结算后阻止超额实际请求', async () => {
  const budget = new TaskUsageBudget(1);
  const release = await budget.beginRequest();
  const original = budget.beginRequest.bind(budget);
  let acquisitions = 0;
  budget.beginRequest = signal => { acquisitions += 1; return original(signal); };
  persistentStorage.setItem('codeghost.endpoint-health.v1', JSON.stringify({ qwen: { status: 'half-open' } }));
  await flushPersistentKv();
  const observed = [];
  const call = watch(run(budget, { onRequestCompleted: event => observed.push(event) }));
  try {
    await until(() => acquisitions === 1);
    assert.equal(requests, 0, '嵌套探活不能绕过已持有的任务准入器');
    release();
    await until(() => requests === 1);
    transports[0].resolve();
    await call.result;
    assert.ok(call.error instanceof TaskBudgetPaused);
    assert.deepEqual(observed.map(event => [event.probe, event.outcome]), [[true, 'success']]);
    assert.equal(requests, 1);
    assert.equal(budget.snapshot().spent, 1);
  } finally { release(); await finish([call]); }
});

for (const purpose of ['summary', 'memory', 'manual']) {
  for (const limit of [1, 10]) {
    test(purpose + '代理共用准入器且结算后复查：额度' + limit, async () => {
      config.saveModelRoutingConfig({ ...config.getModelRoutingConfig(),
        cheapModel: { providerId: 'qwen', model: 'fixture' } });
      const { summarizeContext } = await import('../src/api/contextSummary.ts');
      const { runBigCompaction } = await import('../src/api/sessionMemory.ts');
      const { compactSessionMessages } = await import('../src/api/sessionCompact.ts');
      const budget = new TaskUsageBudget(limit);
      const first = watch(run(budget));
      await until(() => requests === 1);
      const summary = { role: 'user', content: '摘要'.repeat(500) };
      const window = { messages: [summary], summary, dropped: [{ role: 'user', content: '原始证据' }] };
      const options = { providerId: 'qwen', model: 'fixture', apiKey: 'fixture-only-key',
        taskUsageBudget: budget, timeoutMs: purpose === 'manual' ? 500 : 40, onUsage: () => {} };
      const records = Array.from({ length: 8 }, () => ({ t: 'user', text: '保留原始证据' }));
      const second = watch(purpose === 'summary' ? summarizeContext(window, options)
        : purpose === 'manual' ? compactSessionMessages(records, options)
          : runBigCompaction(undefined, ['原始证据'], options));
      try {
        await new Promise(resolve => setTimeout(resolve, 80));
        assert.equal(requests, 1);
        assert.equal(second.settled, false, '自动整理暂停短时限；手动整理仍有独立总时限');
        transports[0].resolve();
        if (limit === 10) {
          await until(() => requests === 2);
          transports[1].resolve();
        }
        await Promise.all([first.result, second.result]);
        assert.equal(first.error, undefined);
        if (purpose === 'memory') { assert.equal(second.value.degraded, limit === 1); }
        else if (limit === 1) { assert.ok(second.error instanceof TaskBudgetPaused); }
        else { assert.equal(second.error, undefined); assert.notEqual(second.value, window); }
        assert.equal(requests, limit === 1 ? 1 : 2);
      } finally { await finish([first, second]); }
    });
  }
}

test('探活耗尽请求数后提前退出仍释放准入租约', async () => {
  const budget = new TaskUsageBudget(10);
  config.saveModelRoutingConfig({ ...config.getModelRoutingConfig(), advanced: { requestLimit: 1 } });
  persistentStorage.setItem('codeghost.endpoint-health.v1', JSON.stringify({ qwen: { status: 'half-open' } }));
  await flushPersistentKv();
  const call = watch(run(budget));
  try {
    await until(() => requests === 1);
    transports[0].resolve();
    await call.result;
    assert.ok(call.error);
    assert.equal(call.error.failoverBudgetExhausted, true);
    assert.equal(requests, 1);
    globalThis.fetch = async () => { requests += 1; return successResponse(); };
    const next = await run(budget);
    assert.equal(next.text, 'fixture');
    assert.equal(requests, 2);
  } finally { await finish([call]); }
});
