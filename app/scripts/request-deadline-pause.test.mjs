import test, { beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createRequestDeadline } from '../src/api/requestDeadline.ts';

const deadlines = [];
const create = (...args) => {
  const deadline = createRequestDeadline(...args);
  deadlines.push(deadline);
  return deadline;
};
const deferred = () => {
  let resolve;
  const promise = new Promise(accept => { resolve = accept; });
  return { promise, resolve };
};
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 }));
afterEach(() => { deadlines.splice(0).forEach(deadline => deadline.dispose()); mock.timers.reset(); });

for (const order of [[0, 1], [1, 0]]) {
  test('重叠暂停只在最后一个等待结束后恢复：' + order.join(','), async () => {
    const deadline = create(100);
    mock.timers.tick(30);
    const gates = [deferred(), deferred()];
    const waits = gates.map(gate => deadline.pauseFor(() => gate.promise));
    waits.forEach(wait => { void wait.catch(() => {}); });
    mock.timers.tick(500);
    gates[order[0]].resolve();
    await waits[order[0]];
    mock.timers.tick(500);
    assert.equal(deadline.signal.aborted, false);
    assert.equal(deadline.remainingMs(), 70);
    deadline.check();
    gates[order[1]].resolve();
    await waits[order[1]];
    mock.timers.tick(69);
    deadline.check();
    mock.timers.tick(1);
    assert.equal(deadline.expired(), true);
    assert.match(String(deadline.signal.reason), /FAILOVER_DEADLINE/);
  });
}

test('暂停期间remainingMs与check保持进入前余额', async () => {
  const deadline = create(100);
  mock.timers.tick(40);
  const gate = deferred();
  const pending = deadline.pauseFor(() => gate.promise);
  void pending.catch(() => {});
  mock.timers.tick(1000);
  assert.equal(deadline.remainingMs(), 60);
  assert.doesNotThrow(deadline.check);
  gate.resolve();
  await pending;
  assert.equal(deadline.remainingMs(), 60);
});

test('嵌套暂停内层退出不能重启外层计时', async () => {
  const deadline = create(100);
  mock.timers.tick(20);
  await deadline.pauseFor(async () => {
    await deadline.pauseFor(async () => { mock.timers.tick(500); });
    mock.timers.tick(500);
    assert.equal(deadline.signal.aborted, false);
    assert.equal(deadline.remainingMs(), 80);
  });
  mock.timers.tick(80);
  assert.equal(deadline.expired(), true);
});

test('顺序多次暂停不补回已用时间', async () => {
  const deadline = create(100);
  for (const remaining of [70, 40, 10]) {
    mock.timers.tick(30);
    await deadline.pauseFor(async () => { mock.timers.tick(500); });
    assert.equal(deadline.remainingMs(), remaining);
  }
  mock.timers.tick(10);
  assert.equal(deadline.expired(), true);
});

for (const synchronous of [true, false]) {
  test('暂停异常保留原始原因且只恢复余额：同步' + synchronous, async () => {
    const deadline = create(100);
    const reason = new Error('fixture wait failure');
    mock.timers.tick(40);
    await assert.rejects(deadline.pauseFor(() => {
      mock.timers.tick(500);
      if (synchronous) throw reason;
      return Promise.reject(reason);
    }), error => error === reason);
    assert.equal(deadline.remainingMs(), 60);
    mock.timers.tick(60);
    assert.equal(deadline.expired(), true);
  });
}

test('一个重叠等待异常不能恢复另一个等待的倒计时', async () => {
  const deadline = create(100);
  const gate = deferred();
  const pending = deadline.pauseFor(() => gate.promise);
  void pending.catch(() => {});
  await assert.rejects(deadline.pauseFor(async () => { throw new Error('fixture'); }));
  mock.timers.tick(500);
  assert.equal(deadline.signal.aborted, false);
  gate.resolve();
  await pending;
  mock.timers.tick(100);
  assert.equal(deadline.expired(), true);
});

test('父取消立即结束所有等待，迟到结果不复活时限', async () => {
  const parent = new AbortController();
  const deadline = create(100, parent.signal);
  const gates = [deferred(), deferred()];
  const results = gates.map(gate => deadline.pauseFor(() => gate.promise).catch(error => error));
  mock.timers.tick(500);
  const reason = new DOMException('fixture user stop', 'AbortError');
  parent.abort(reason);
  assert.deepEqual(await Promise.all(results), [reason, reason]);
  gates.forEach(gate => gate.resolve());
  await nextTurn();
  mock.timers.tick(1000);
  assert.equal(deadline.signal.reason, reason);
  assert.equal(deadline.expired(), false);
});

test('预先取消不进入等待回调', async () => {
  const parent = new AbortController();
  parent.abort('fixture pre-cancelled');
  const deadline = create(100, parent.signal);
  await assert.rejects(deadline.pauseFor(async () => assert.fail('不得进入')), reason => reason === parent.signal.reason);
});

test('已到时但timer未调度时不能用暂停续命', async () => {
  const deadline = create(100);
  mock.timers.setTime(1200);
  let entered = false;
  const outcome = await deadline.pauseFor(async () => { entered = true; }).catch(error => error);
  assert.equal(entered, false);
  assert.match(String(outcome), /FAILOVER_DEADLINE/);
});

test('dispose期间的迟到等待不得重新安排timer', async () => {
  const deadline = create(100);
  const gates = [deferred(), deferred()];
  const pending = gates.map(gate => deadline.pauseFor(() => gate.promise));
  deadline.dispose();
  gates.forEach(gate => gate.resolve());
  await Promise.all(pending);
  mock.timers.tick(1000);
  assert.equal(deadline.signal.aborted, false);
});

test('自定义超时原因保持同一对象', () => {
  const reason = new DOMException('Summary timeout', 'TimeoutError');
  const deadline = create(100, undefined, reason);
  mock.timers.tick(100);
  assert.equal(deadline.signal.reason, reason);
  assert.equal(deadline.expired(), true);
});
