import test, { beforeEach } from 'node:test';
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
const { TaskUsageBudget, TaskBudgetPaused, createTaskUsageBudget } = await import('../src/api/taskUsageBudget.ts');
const { persistentStorage, flushPersistentKv } = await import('../src/api/persistentKv.ts');
const { USAGE_BUDGET_KEY, UsageBudgetExceeded } = await import('../src/api/usageBudget.ts');
const { USAGE_LEDGER_KEY } = await import('../src/api/usageLedger.ts');
const config = await import('../src/api/providerConfig.ts');
const { streamChatDetailed, testProviderConnection } = await import('../src/api/chat.ts');
const { listEndpointStats } = await import('../src/api/providerStats.ts');
const success = {
  providerId: 'qwen', model: 'fixture', probe: false, outcome: 'success', durationMs: 1,
  usage: { inputTokens: 1000, outputTokens: 0 },
};
const deferred = () => {
  let resolve;
  const promise = new Promise(accept => { resolve = accept; });
  return { promise, resolve };
};
const eventually = async predicate => {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, '等待显式夹具状态超时');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};
let requests;
const response = () => new Response(
  'data: {"choices":[{"delta":{"content":"fixture reply"},"finish_reason":"stop"}],' +
    '"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } },
);
const run = (budget, signal) => streamChatDetailed('qwen', 'fixture', [{ role: 'user', content: 'fixture' }],
  () => {}, signal, [], 'fixture-only-key', undefined, undefined,
  { singleProvider: true, maxAttempts: 2, taskUsageBudget: budget });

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
  globalThis.fetch = async () => { requests += 1; return response(); };
});

test('零额度两个并发调用不能共用一次允许', async () => {
  const approvals = [deferred(), deferred()];
  const ready = [];
  let prompts = 0;
  const budget = new TaskUsageBudget(0, () => approvals[prompts++].promise);
  const first = budget.beforeRequest().then(() => ready.push('first'));
  const second = budget.beforeRequest().then(() => ready.push('second'));
  try {
    await nextTurn();
    assert.equal(prompts, 1);
    approvals[0].resolve(true);
    await first;
    await nextTurn();
    assert.deepEqual(ready, ['first'], '第一次允许只属于第一个调用');
    assert.equal(prompts, 2, '第二个调用需要独立确认');
    approvals[1].resolve(true);
    await second;
    assert.deepEqual(ready, ['first', 'second']);
    assert.equal(budget.snapshot().limit, 0);
  } finally {
    approvals.forEach(approval => approval.resolve(true));
    await Promise.allSettled([first, second]);
  }
});

test('零额度多请求按顺序逐次确认且不并行显示审批', async () => {
  const approvals = Array.from({ length: 3 }, deferred);
  const notices = [];
  const budget = new TaskUsageBudget(0, notice => {
    notices.push(notice);
    return approvals[notices.length - 1].promise;
  });
  const pending = Array.from({ length: 3 }, () => budget.beforeRequest());
  try {
    for (let index = 0; index < pending.length; index += 1) {
      await nextTurn();
      assert.equal(notices.length, index + 1);
      approvals[index].resolve(true);
      await pending[index];
    }
    assert.deepEqual(notices.map(notice => notice.spent), [0, 0, 0]);
    for (let index = 0; index < 3; index += 1) {
      budget.observe(success);
    }
    assert.equal(budget.snapshot().spent, 3);
    assert.equal(budget.snapshot().limit, 0, '确认许可不等于等待此前请求费用结算');
  } finally {
    approvals.forEach(approval => approval.resolve(true));
    await Promise.allSettled(pending);
  }
});

test('拒绝零额度审批会停止已排队与后续调用', async () => {
  const approval = deferred();
  let prompts = 0;
  const budget = new TaskUsageBudget(0, () => { prompts += 1; return approval.promise; });
  const pending = [budget.beforeRequest(), budget.beforeRequest()];
  const checked = pending.map(operation => assert.rejects(operation, TaskBudgetPaused));
  approval.resolve(false);
  await Promise.all(checked);
  await assert.rejects(() => budget.beforeRequest(), TaskBudgetPaused);
  assert.equal(prompts, 1);
});

test('无人值守零额度不默许任何排队请求', async () => {
  const budget = new TaskUsageBudget(0);
  await Promise.all([assert.rejects(() => budget.beforeRequest(), TaskBudgetPaused),
    assert.rejects(() => budget.beforeRequest(), TaskBudgetPaused)]);
});

test('排队取消立即返回原原因且跳过已取消请求的审批', async () => {
  const approvals = [deferred(), deferred()];
  const controller = new AbortController();
  const reason = new Error('fixture queued stop');
  let prompts = 0;
  const budget = new TaskUsageBudget(0, () => approvals[prompts++].promise);
  const first = budget.beforeRequest();
  const stopped = assert.rejects(budget.beforeRequest(controller.signal), error => error === reason);
  const third = budget.beforeRequest();
  try {
    controller.abort(reason);
    await stopped;
    assert.equal(prompts, 1);
    approvals[0].resolve(true);
    await first;
    await nextTurn();
    assert.equal(prompts, 2);
    approvals[1].resolve(true);
    await third;
  } finally {
    approvals.forEach(approval => approval.resolve(true));
    await Promise.allSettled([first, stopped, third]);
  }
});

for (const lateDecision of [true, false]) {
  test('当前零额度审批取消后的迟到' + lateDecision + '不能转移许可或污染后续请求', async () => {
    const approvals = [deferred(), deferred()];
    const controller = new AbortController();
    const reason = new DOMException('fixture timeout', 'TimeoutError');
    let prompts = 0;
    const budget = new TaskUsageBudget(0, () => approvals[prompts++].promise);
    const first = assert.rejects(budget.beforeRequest(controller.signal), error => error === reason);
    let nextReady = false;
    const second = budget.beforeRequest().then(() => { nextReady = true; });
    try {
      await nextTurn();
      controller.abort(reason);
      await first;
      await nextTurn();
      assert.equal(prompts, 2);
      approvals[0].resolve(lateDecision);
      await nextTurn();
      assert.equal(nextReady, false);
      approvals[1].resolve(true);
      await second;
      assert.equal(nextReady, true);
    } finally {
      approvals.forEach(approval => approval.resolve(true));
      await Promise.allSettled([first, second]);
    }
  });
}

test('预先取消不会产生审批或消耗下一请求的许可', async () => {
  const controller = new AbortController();
  controller.abort('fixture pre-aborted');
  let prompts = 0;
  const budget = new TaskUsageBudget(0, async () => { prompts += 1; return true; });
  await assert.rejects(() => budget.beforeRequest(controller.signal), error => error === controller.signal.reason);
  assert.equal(prompts, 0);
  await budget.beforeRequest();
  assert.equal(prompts, 1);
});

for (const synchronous of [false, true]) {
  test('审批回调' + (synchronous ? '同步抛错' : '异步拒绝') + '只拒绝当前请求', async () => {
    const reason = new Error('fixture decision failed');
    let prompts = 0;
    const budget = new TaskUsageBudget(0, () => {
      prompts += 1;
      if (prompts > 1) return Promise.resolve(true);
      if (synchronous) throw reason;
      return Promise.reject(reason);
    });
    const first = assert.rejects(budget.beforeRequest(), error => error === reason);
    const second = budget.beforeRequest();
    await first;
    await second;
    assert.equal(prompts, 2);
  });
}

test('不限额及正额度共享续额语义保持不变', async () => {
  let prompts = 0;
  const decide = async () => { prompts += 1; return true; };
  const unlimited = createTaskUsageBudget(decide);
  await Promise.all([unlimited.beforeRequest(), unlimited.beforeRequest()]);
  assert.equal(unlimited.snapshot(), undefined);
  assert.equal(prompts, 0);
  const budget = new TaskUsageBudget(1, decide);
  await budget.beforeRequest();
  budget.observe({ ...success, outcome: 'failure' });
  assert.equal(budget.snapshot().spent, 0);
  budget.observe(success);
  await Promise.all([budget.beforeRequest(), budget.beforeRequest()]);
  assert.equal(prompts, 1);
  assert.equal(budget.snapshot().limit, 2);
  budget.observe({ ...success, model: 'fixture-unpriced' });
  assert.equal(budget.snapshot().unpriced, 1);
  await budget.beforeRequest();
});

test('正额度拒绝及取消仍沿用既有行为', async () => {
  const stopped = new TaskUsageBudget(1);
  stopped.observe(success);
  await assert.rejects(() => stopped.beforeRequest(), TaskBudgetPaused);
  await assert.rejects(() => stopped.beforeRequest(), TaskBudgetPaused);
  const controller = new AbortController();
  const pending = new TaskUsageBudget(1, () => new Promise(() => {}));
  pending.observe(success);
  const checked = assert.rejects(pending.beforeRequest(controller.signal), { name: 'AbortError' });
  controller.abort();
  await checked;
  assert.throws(() => new TaskUsageBudget(-1), /预算必须/);
});

test('真实请求层：两并发调用必须分别确认才各自发送', async () => {
  const approvals = [deferred(), deferred()];
  const controller = new AbortController();
  let prompts = 0;
  let completed = 0;
  const budget = new TaskUsageBudget(0, () => approvals[prompts++].promise);
  const pending = Array.from({ length: 2 }, () => run(budget, controller.signal).then(() => { completed += 1; }));
  try {
    await eventually(() => prompts === 1);
    assert.equal(requests, 0);
    approvals[0].resolve(true);
    await eventually(() => prompts === 2 || completed === 2);
    await nextTurn();
    assert.equal(requests, 1);
    assert.equal(prompts, 2);
    approvals[1].resolve(true);
    await Promise.all(pending);
    assert.equal(requests, 2);
  } finally {
    controller.abort();
    approvals.forEach(approval => approval.resolve(true));
    await Promise.allSettled(pending);
  }
});

test('真实请求层：503重试必须重新确认，拒绝时不重发且不污染健康统计', async () => {
  let prompts = 0;
  globalThis.fetch = async () => { requests += 1; return new Response('fixture unavailable', { status: 503 }); };
  const before = listEndpointStats().reduce((sum, row) => sum + row.requests, 0);
  const budget = new TaskUsageBudget(0, async () => { prompts += 1; return prompts === 1; });
  await assert.rejects(() => run(budget), TaskBudgetPaused);
  assert.equal(prompts, 2);
  assert.equal(requests, 1);
  assert.equal(listEndpointStats().reduce((sum, row) => sum + row.requests, 0) - before, 1);
});

test('真实请求层：独立探活也需要逐次确认', async () => {
  let prompts = 0;
  const budget = new TaskUsageBudget(0, async () => { prompts += 1; return true; });
  for (let index = 0; index < 2; index += 1) {
    await testProviderConnection('qwen', 'fixture', undefined, undefined, undefined, budget);
  }
  assert.equal(prompts, 2);
  assert.equal(requests, 2);
});

test('真实请求层：单次确认不能绕过后续日预算检查或留给下一请求', async () => {
  let prompts = 0;
  const budget = new TaskUsageBudget(0, async () => {
    prompts += 1;
    if (prompts === 1) persistentStorage.setItem(USAGE_BUDGET_KEY, '{"daily":0}');
    return true;
  });
  await assert.rejects(() => run(budget), UsageBudgetExceeded);
  assert.equal(requests, 0);
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{}');
  await flushPersistentKv();
  await run(budget);
  assert.equal(prompts, 2);
  assert.equal(requests, 1);
});
