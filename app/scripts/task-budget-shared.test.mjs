import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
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
const { streamChatDetailed } = await import('../src/api/chat.ts');
const { listEndpointStats } = await import('../src/api/providerStats.ts');
const success = {
  providerId: 'qwen', model: 'fixture', probe: false, outcome: 'success', durationMs: 1,
  usage: { inputTokens: 1000, outputTokens: 0 },
};
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
};
const watch = promise => {
  const state = { settled: false, error: undefined };
  state.result = promise.then(() => { state.settled = true; }, error => {
    state.settled = true;
    state.error = error;
  });
  return state;
};
const exhausted = decide => {
  const budget = new TaskUsageBudget(1, decide);
  budget.observe(success);
  return budget;
};
const run = (budget, signal) => streamChatDetailed('qwen', 'fixture', [{ role: 'user', content: 'fixture' }],
  () => {}, signal, [], 'fixture-only-key', undefined, undefined,
  { singleProvider: true, maxAttempts: 1, taskUsageBudget: budget });
let requests;

beforeEach(async () => {
  requests = 0;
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
    return new Response('data: {"choices":[{"delta":{"content":"fixture"},"finish_reason":"stop"}],' +
      '"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
  };
});

for (const cancelled of [0, 1]) {
  for (const approved of [true, false]) {
    test('正额度第' + (cancelled + 1) + '个等待者取消不影响其余等待者的' + approved + '决定', async () => {
      const approval = deferred();
      const controllers = [new AbortController(), new AbortController()];
      const reason = new DOMException('fixture independent timeout', 'TimeoutError');
      let prompts = 0;
      const budget = exhausted(() => { prompts += 1; return approval.promise; });
      const calls = controllers.map(controller => watch(budget.beforeRequest(controller.signal)));
      try {
        assert.equal(prompts, 1);
        controllers[cancelled].abort(reason);
        await calls[cancelled].result;
        assert.equal(calls[cancelled].error, reason);
        await nextTurn();
        assert.equal(calls[1 - cancelled].settled, false, '取消只结束当前等待者');
        assert.equal(budget.snapshot().limit, 1);
        approval.resolve(approved);
        await calls[1 - cancelled].result;
        if (approved) {
          assert.equal(calls[1 - cancelled].error, undefined);
          assert.equal(budget.snapshot().limit, 2);
        } else {
          assert.ok(calls[1 - cancelled].error instanceof TaskBudgetPaused);
          await assert.rejects(budget.beforeRequest(), TaskBudgetPaused);
        }
        assert.equal(prompts, 1);
        controllers.forEach(controller => assert.equal(getEventListeners(controller.signal, 'abort').length, 0));
      } finally {
        approval.resolve(true);
        await Promise.all(calls.map(call => call.result));
      }
    });
  }
}

for (const late of [true, false, 'error']) {
  test('所有等待者取消后的迟到' + late + '不授额、不拒绝新审批', async () => {
    const approvals = [deferred(), deferred()];
    const controllers = [new AbortController(), new AbortController()];
    let prompts = 0;
    const budget = exhausted(() => approvals[prompts++].promise);
    const calls = controllers.map(controller => watch(budget.beforeRequest(controller.signal)));
    let fresh;
    let joined;
    try {
      controllers.forEach((controller, index) => controller.abort('fixture cancel ' + index));
      fresh = watch(budget.beforeRequest());
      await Promise.all(calls.map(call => call.result));
      controllers.forEach((controller, index) => assert.equal(calls[index].error, controller.signal.reason));
      await nextTurn();
      assert.equal(prompts, 2, '新请求不能加入已无等待者的旧审批');
      joined = watch(budget.beforeRequest());
      assert.equal(prompts, 2, '旧审批收尾不能清除新审批');
      if (late === 'error') approvals[0].reject(new Error('fixture late failure'));
      else approvals[0].resolve(late);
      await nextTurn();
      assert.equal(budget.snapshot().limit, 1);
      assert.equal(fresh.settled, false);
      assert.equal(joined.settled, false);
      approvals[1].resolve(true);
      await Promise.all([fresh.result, joined.result]);
      assert.equal(fresh.error, undefined);
      assert.equal(joined.error, undefined);
      assert.equal(budget.snapshot().limit, 2);
      controllers.forEach(controller => assert.equal(getEventListeners(controller.signal, 'abort').length, 0));
    } finally {
      approvals.forEach(approval => approval.resolve(true));
      await Promise.all([...calls, fresh, joined].filter(Boolean).map(call => call.result));
    }
  });
}

for (const synchronous of [true, false]) {
  test('正额度共享回调' + (synchronous ? '同步抛错' : '异步失败') + '不被当作永久拒绝', async () => {
    const reason = new Error('fixture approval unavailable');
    let prompts = 0;
    const budget = exhausted(() => {
      prompts += 1;
      if (prompts > 1) return Promise.resolve(true);
      if (synchronous) throw reason;
      return Promise.reject(reason);
    });
    const calls = [watch(budget.beforeRequest()), watch(budget.beforeRequest())];
    await Promise.all(calls.map(call => call.result));
    calls.forEach(call => assert.equal(call.error, reason));
    assert.equal(prompts, 1);
    await budget.beforeRequest();
    assert.equal(prompts, 2);
    assert.equal(budget.snapshot().limit, 2);
  });
}

test('预先取消及回调内部同步取消不遗留许可', async () => {
  const controller = new AbortController();
  let prompts = 0;
  const budget = exhausted(() => {
    prompts += 1;
    if (prompts === 1) controller.abort('fixture callback cancellation');
    return Promise.resolve(true);
  });
  const preCancelled = new AbortController();
  preCancelled.abort('fixture pre-cancelled');
  await assert.rejects(budget.beforeRequest(preCancelled.signal), error => error === preCancelled.signal.reason);
  assert.equal(prompts, 0);
  await assert.rejects(budget.beforeRequest(controller.signal), error => error === controller.signal.reason);
  assert.equal(budget.snapshot().limit, 1);
  await budget.beforeRequest();
  assert.equal(prompts, 2);
  assert.equal(budget.snapshot().limit, 2);
});

test('回调同步重入仍共用一份审批且只续额一次', async () => {
  const approval = deferred();
  let prompts = 0;
  let nested;
  const budget = exhausted(() => {
    prompts += 1;
    if (prompts === 1) nested = watch(budget.beforeRequest());
    return approval.promise;
  });
  const outer = watch(budget.beforeRequest());
  try {
    assert.equal(prompts, 1);
    approval.resolve(true);
    await Promise.all([outer.result, nested.result]);
    assert.equal(outer.error, undefined);
    assert.equal(nested.error, undefined);
    assert.equal(budget.snapshot().limit, 2);
  } finally {
    approval.resolve(true);
    await Promise.all([outer.result, nested.result]);
  }
});

test('回调同步重入的子等待者取消不能废弃尚未返回的外层请求', async () => {
  const approval = deferred();
  const controller = new AbortController();
  let prompts = 0;
  let nested;
  const budget = exhausted(() => {
    prompts += 1;
    if (prompts === 1) {
      nested = watch(budget.beforeRequest(controller.signal));
      controller.abort('fixture nested stopped');
    }
    return approval.promise;
  });
  const outer = watch(budget.beforeRequest());
  try {
    await nested.result;
    await nextTurn();
    assert.equal(nested.error, controller.signal.reason);
    assert.equal(outer.settled, false);
    assert.equal(prompts, 1);
    approval.resolve(true);
    await outer.result;
    assert.equal(outer.error, undefined);
    assert.equal(budget.snapshot().limit, 2);
  } finally {
    approval.resolve(true);
    await Promise.all([outer.result, nested.result]);
  }
});

test('同一signal的多个等待者取消后，新审批可以立即开始', async () => {
  const approvals = [deferred(), deferred()];
  const controller = new AbortController();
  let prompts = 0;
  const budget = exhausted(() => approvals[prompts++].promise);
  const calls = [watch(budget.beforeRequest(controller.signal)), watch(budget.beforeRequest(controller.signal))];
  let fresh;
  try {
    controller.abort('fixture shared parent stopped');
    fresh = watch(budget.beforeRequest());
    assert.equal(prompts, 2);
    await Promise.all(calls.map(call => call.result));
    calls.forEach(call => assert.equal(call.error, controller.signal.reason));
    approvals[0].resolve(false);
    approvals[1].resolve(true);
    await fresh.result;
    assert.equal(fresh.error, undefined);
    assert.equal(budget.snapshot().limit, 2);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  } finally {
    approvals.forEach(approval => approval.resolve(true));
    await Promise.all([...calls, fresh].filter(Boolean).map(call => call.result));
  }
});

test('决定落定前全部取消不能因微任务顺序留下追加额度', async () => {
  const approval = deferred();
  const controller = new AbortController();
  const budget = exhausted(() => approval.promise);
  const call = watch(budget.beforeRequest(controller.signal));
  approval.resolve(true);
  controller.abort('fixture cancelled before decision commit');
  await call.result;
  assert.equal(call.error, controller.signal.reason);
  await nextTurn();
  assert.equal(budget.snapshot().limit, 1);
});

test('审批期间实际结算变化仍只在最新花费上追加原固定档位', async () => {
  const approval = deferred();
  const notices = [];
  const budget = exhausted(notice => { notices.push(notice); return approval.promise; });
  const calls = [budget.beforeRequest(), budget.beforeRequest()];
  budget.observe(success);
  budget.observe({ ...success, model: 'fixture-unpriced' });
  approval.resolve(true);
  await Promise.all(calls);
  assert.deepEqual(notices, [{ spent: 1, limit: 1, unpriced: 0, increment: 1 }]);
  assert.deepEqual(budget.snapshot(), { spent: 2, limit: 3, unpriced: 1, increment: 1 });
});

test('没有人工回调的正额度任务停止且不会产生请求', async () => {
  const budget = exhausted();
  await assert.rejects(run(budget), TaskBudgetPaused);
  await assert.rejects(budget.beforeRequest(), TaskBudgetPaused);
  assert.equal(requests, 0);
});

for (const globalLimit of [false, true]) {
  test('实际请求层：首等待取消，幸存者' + (globalLimit ? '仍被日预算阻断' : '确认后只发送一次'), async () => {
    const failuresBefore = listEndpointStats().reduce((total, entry) => total + entry.failures, 0);
    const approval = deferred();
    const controller = new AbortController();
    const reason = new DOMException('fixture cancelled sibling', 'TimeoutError');
    let prompts = 0;
    const budget = exhausted(() => { prompts += 1; return approval.promise; });
    const first = watch(run(budget, controller.signal));
    const second = watch(run(budget));
    try {
      const until = Date.now() + 3000;
      while (prompts === 0) {
        assert.ok(Date.now() < until, '等待显式HTTP夹具审批超时');
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      await nextTurn();
      assert.equal(prompts, 1);
      assert.equal(requests, 0);
      controller.abort(reason);
      await first.result;
      assert.equal(first.error, reason);
      await nextTurn();
      assert.equal(second.settled, false);
      if (globalLimit) {
persistentStorage.setItem(USAGE_BUDGET_KEY, '{"daily":0}');
        await flushPersistentKv();
      }
      approval.resolve(true);
      await second.result;
      if (globalLimit) assert.ok(second.error instanceof UsageBudgetExceeded);
      else assert.equal(second.error, undefined);
      assert.equal(requests, globalLimit ? 0 : 1);
      assert.equal(prompts, 1);
      assert.equal(listEndpointStats().reduce((total, entry) => total + entry.failures, 0), failuresBefore);
    } finally {
      approval.resolve(true);
      await Promise.all([first.result, second.result]);
    }
  });
}

test('健康断言正控制：实际HTTP失败确实增加失败计数', async () => {
  const before = listEndpointStats().reduce((total, entry) => total + entry.failures, 0);
  globalThis.fetch = async () => { requests += 1; return new Response('fixture failure', { status: 503 }); };
  await assert.rejects(run(new TaskUsageBudget(undefined)));
  assert.equal(requests, 1);
  assert.equal(listEndpointStats().reduce((total, entry) => total + entry.failures, 0), before + 1);
});
