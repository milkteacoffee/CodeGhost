import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { TaskBudgetAdmission } from '../src/api/taskBudgetAdmission.ts';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

const local = new Map();
const invoke = createPersistentKvFixture();
Object.assign(globalThis, {
  localStorage: {
    getItem: key => local.get(key) ?? null,
    setItem: (key, value) => local.set(key, value),
    removeItem: key => local.delete(key),
  },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } },
});
const { TaskUsageBudget, beginTaskBudgetRequest } = await import('../src/api/taskUsageBudget.ts');
const deferred = () => {
  let resolve;
  const promise = new Promise(accept => { resolve = accept; });
  return { promise, resolve };
};
const watch = promise => {
  const state = { settled: false, error: undefined, release: undefined };
  state.result = promise.then(release => { Object.assign(state, { settled: true, release }); }, error => {
    Object.assign(state, { settled: true, error });
  });
  return state;
};
const legacy = { beforeRequest: async () => {}, observe: () => {} };

test('准入FIFO且活动租约重复释放不会越过下一持有者', async () => {
  const gate = new TaskBudgetAdmission();
  const first = await gate.acquire();
  const order = [];
  const second = watch(gate.acquire().then(release => { order.push(2); return release; }));
  const third = watch(gate.acquire().then(release => { order.push(3); return release; }));
  await nextTurn();
  assert.equal(second.settled, false);
  first();
  first();
  await second.result;
  assert.equal(third.settled, false);
  assert.deepEqual(order, [2]);
  second.release();
  await third.result;
  assert.deepEqual(order, [2, 3]);
  third.release();
  third.release();
  const fresh = await gate.acquire();
  fresh();
});

test('排队取消保留原原因、移除监听器、不影响其余FIFO等待者', async () => {
  const gate = new TaskBudgetAdmission();
  const first = await gate.acquire();
  const controllers = [new AbortController(), new AbortController()];
  const second = watch(gate.acquire(controllers[0].signal));
  const third = watch(gate.acquire(controllers[1].signal));
  assert.equal(getEventListeners(controllers[0].signal, 'abort').length, 1);
  const reason = new DOMException('fixture stopped waiter', 'TimeoutError');
  controllers[0].abort(reason);
  await second.result;
  assert.equal(second.error, reason);
  assert.equal(getEventListeners(controllers[0].signal, 'abort').length, 0);
  first();
  await third.result;
  assert.equal(getEventListeners(controllers[1].signal, 'abort').length, 0);
  third.release();
});

test('活动请求的signal取消不能提前释放租约', async () => {
  const gate = new TaskBudgetAdmission();
  const controller = new AbortController();
  const first = await gate.acquire(controller.signal);
  const second = watch(gate.acquire());
  controller.abort('fixture active stopped');
  await nextTurn();
  assert.equal(second.settled, false);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  first();
  await second.result;
  second.release();
});

test('全部排队者取消后新请求仍可准入，预取消不占位', async () => {
  const gate = new TaskBudgetAdmission();
  const controller = new AbortController();
  controller.abort('fixture already stopped');
  await assert.rejects(gate.acquire(controller.signal), error => error === controller.signal.reason);
  const first = await gate.acquire();
  const waiting = new AbortController();
  const calls = [watch(gate.acquire(waiting.signal)), watch(gate.acquire(waiting.signal))];
  waiting.abort('fixture clear all');
  await Promise.all(calls.map(call => call.result));
  calls.forEach(call => assert.equal(call.error, waiting.signal.reason));
  assert.equal(getEventListeners(waiting.signal, 'abort').length, 0);
  first();
  const fresh = await gate.acquire();
  fresh();
});

test('受控注册竞争：监听器注册期间取消也不能留队或重复拒绝', async () => {
  const gate = new TaskBudgetAdmission();
  const first = await gate.acquire();
  const controller = new AbortController();
  const register = controller.signal.addEventListener.bind(controller.signal);
  controller.signal.addEventListener = (...args) => {
    register(...args);
    controller.abort('fixture register race');
  };
  await assert.rejects(gate.acquire(controller.signal), error => error === controller.signal.reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  first();
  const fresh = await gate.acquire();
  fresh();
});

test('独立准入器不共享锁', async () => {
  const first = await new TaskBudgetAdmission().acquire();
  const second = await new TaskBudgetAdmission().acquire();
  first();
  second();
});

test('额度复查抛错释放持有者，后续请求不会死锁', async () => {
  const budget = new TaskUsageBudget(1);
  const original = budget.beforeRequest.bind(budget);
  const reason = new Error('fixture recheck failure');
  let checks = 0;
  budget.beforeRequest = async signal => {
    checks += 1;
    await original(signal);
    if (checks === 2) { throw reason; }
  };
  await assert.rejects(budget.beginRequest(), error => error === reason);
  budget.beforeRequest = original;
  const release = await budget.beginRequest();
  release();
});

test('准入授权前后取消均保留原因并释放，不锁住未来请求', async () => {
  for (const phase of ['before-acquire', 'after-recheck']) {
    const budget = new TaskUsageBudget(1);
    const controller = new AbortController();
    const original = budget.beforeRequest.bind(budget);
    let checks = 0;
    budget.beforeRequest = async signal => {
      checks += 1;
      await original(signal);
      if (checks === (phase === 'before-acquire' ? 1 : 2)) { controller.abort(phase); }
    };
    await assert.rejects(budget.beginRequest(controller.signal), error => error === phase);
    budget.beforeRequest = original;
    const release = await budget.beginRequest();
    release();
  }
});

test('兼容旧预算对象、无预算调用和可绑定的新方法', async () => {
  let checks = 0;
  const release = await beginTaskBudgetRequest({ ...legacy, beforeRequest: async () => { checks += 1; } });
  release();
  release();
  assert.equal(checks, 1);
  const emptyRelease = await beginTaskBudgetRequest();
  emptyRelease();
  const budget = new TaskUsageBudget(undefined);
  const releases = await Promise.all([beginTaskBudgetRequest(budget), beginTaskBudgetRequest(budget)]);
  releases.forEach(finish => finish());
});

test('外层暂停失败后迟到授权必须释放且只释放一次', async () => {
  const ready = deferred();
  const reason = new Error('fixture outer wait failed');
  let releases = 0;
  let work;
  const budget = { ...legacy, beginRequest: async () => { await ready.promise; return () => { releases += 1; }; } };
  await assert.rejects(beginTaskBudgetRequest(budget, undefined, operation => {
    work = watch(operation());
    return Promise.reject(reason);
  }), error => error === reason);
  assert.equal(releases, 0);
  ready.resolve();
  await work.result;
  assert.equal(work.error, undefined);
  assert.equal(releases, 1);
});

test('未知模型价格只累计未定价数，不伪造费用或改变后续准入合同', async () => {
  const budget = new TaskUsageBudget(1);
  const first = await budget.beginRequest();
  const second = watch(budget.beginRequest());
  await nextTurn();
  assert.equal(second.settled, false);
  budget.observe({ providerId: 'qwen', model: 'fixture-unpriced', outcome: 'success', probe: false,
    durationMs: 1, usage: { inputTokens: 1000, outputTokens: 1000 } });
  assert.deepEqual(budget.snapshot(), { spent: 0, limit: 1, unpriced: 1, increment: 1 });
  first();
  await second.result;
  assert.equal(second.error, undefined);
  second.release();
});

for (const rejectPause of [false, true]) {
  test('已授权到暂停返回间取消时原原因不丢失且只释放一次：拒绝' + rejectPause, async () => {
    const controller = new AbortController();
    const reason = new DOMException('fixture grant cancellation', 'TimeoutError');
    let releases = 0;
    const budget = { ...legacy, beginRequest: async () => () => { releases += 1; } };
    await assert.rejects(beginTaskBudgetRequest(budget, controller.signal, async operation => {
      await operation();
      controller.abort(reason);
      if (rejectPause) { throw reason; }
    }), error => error === reason);
    assert.equal(releases, 1);
  });
}

test('外层取消后迟到授权先释放再抛原原因', async () => {
  const ready = deferred();
  const controller = new AbortController();
  let work;
  let releases = 0;
  const budget = { ...legacy, beginRequest: async () => { await ready.promise; return () => { releases += 1; }; } };
  await assert.rejects(beginTaskBudgetRequest(budget, controller.signal, operation => {
    work = watch(operation());
    controller.abort('fixture abandoned acquisition');
    return Promise.reject(controller.signal.reason);
  }), error => error === controller.signal.reason);
  ready.resolve();
  await work.result;
  assert.equal(work.error, controller.signal.reason);
  assert.equal(releases, 1);
});
