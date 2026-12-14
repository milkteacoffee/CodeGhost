import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import { ast, deferred, fixture, awaitEntered } from './composer-submission-fixture.mjs';

for (const newSession of [false, true]) {
  test(`${newSession ? '首次' : '已有会话'}准备期间停止无需等待准备返回，输入与原验证保持`, async () => {
    const f = fixture({ newSession });
    const original = { status: 'err', badge: ['err', '检查失败'], meta: '旧检查', model: '旧模型',
      startedAt: 'original-start', completedAt: 'original-end', turnCount: 4, attention: true,
      continuationState: { required: true }, lastVerification: { status: 'failed' } };
    if (!newSession) Object.assign(f.box.s, original);
    const pending = f.box.send(); await awaitEntered(f.entered, pending);
    if (newSession) {
      const created = f.log.find(item => item.type === 'CREATE_SESSION').payload;
      f.box.currentRunKey = `work:${created.id}`;
      f.box.s = created; f.box.state.sessionId = created.id; f.box.state.sessions.work = [created];
      f.box.visibleSessionRef.current.id = created.id;
    }
    const finished = pending.then(() => true);
    f.box.stop();
    let timeout;
    try {
      assert.equal(f.controllers[0].signal.aborted, true, '停止必须连接准备阶段共用信号');
      assert.equal(await Promise.race([finished, new Promise(resolve => { timeout = setTimeout(() => resolve(false), 100); })]), true,
        '不能等未响应的准备依赖才结束发送锁');
      assert.equal(f.users().length, 0); assert.equal(f.box.preparingSend.current, null);
      assert.equal(f.box.preparingTurn.current, null); assert.equal(f.box.runsRef.current.size, 0);
      assert.equal(f.input().draft, '原任务'); assert.equal(f.input().attachments[0], f.sentAttachment);
      assert.equal(f.input().references[0], f.sentReference);
      assert.equal(f.log.filter(item => item.type === 'CHECKPOINTS').length, 0);
      assert.equal(f.log.filter(item => item.type === 'APPEND_SESSION_MESSAGE').length, 0);
      const restored = f.log.filter(item => item.type === 'UPDATE_MODE_SESSION').at(-1).payload.patch;
      assert.equal(restored.status, newSession ? 'done' : 'err');
      assert.equal(restored.turnCount, newSession ? 0 : 4);
      assert.equal('lastVerification' in restored, false);
      if (!newSession) for (const key of ['badge', 'meta', 'model', 'startedAt', 'completedAt', 'attention', 'continuationState']) {
        assert.deepEqual(restored[key], original[key], key);
      }
    } finally { clearTimeout(timeout); f.release(); await pending; }
    assert.equal(f.users().length, 0, '迟到准备不能复活被停止的发送');
  });
}

test('停止后迟到的准备写回、通知、后台记忆均失效，明确重发只提交一次', async () => {
  const f = fixture(); const gate = deferred(); const entered = deferred();
  f.box.prepareSessionTurn = async (_input, _context, callbacks) => {
    entered.resolve(); await gate.promise;
    callbacks.persist({ turnCount: 99, continuationState: null });
    callbacks.notify('迟到准备通知');
    callbacks.persistLater({ memory: { text: '迟到记忆' } }, { expected: {} });
    return { messages: [], history: [] };
  };
  const pending = f.box.send();
  await awaitEntered(entered.promise, pending, '可迟到写回的上下文准备');
  f.box.stop();
  await pending;
  const settled = f.log.length;
  gate.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.log.length, settled, '停止后的旧准备不能污染会话');
  f.box.prepareSessionTurn = async () => ({ messages: [], history: [] });
  await f.box.send();
  assert.equal(f.users().length, 1); assert.equal(f.users()[0].payload.message.text, '原任务');
  assert.equal(f.input().draft, '');
});

test('停止准备会暂停同会话队列，切会话或陈旧停止回调不取消另一会话准备', async () => {
  const f = fixture(); const queued = { id: 'queued', text: '待处理', attachments: [], references: [],
    time: '', context: f.box.sendContext, paused: false };
  f.box.queueRef.current = [queued];
  const pending = f.box.send(undefined, queued); await awaitEntered(f.entered, pending);
  const originalSession = f.box.s;
  f.box.visibleSessionRef.current.id = 'two';
  f.box.latestState.current = { ...f.box.state, sessionId: 'two', sessions: { work: [{ ...originalSession, id: 'two' }] } };
  f.box.stop();
  assert.equal(f.controllers[0].signal.aborted, false, '陈旧回调不停止原会话');
  assert.equal(f.box.queueRef.current[0].paused, false);
  f.box.s = { ...originalSession, id: 'two' }; f.box.currentRunKey = 'work:two';
  f.box.stop();
  assert.equal(f.controllers[0].signal.aborted, false, '当前会话停止不取消后台准备');
  f.box.s = originalSession; f.box.currentRunKey = 'work:one';
  f.box.visibleSessionRef.current.id = 'one'; f.box.latestState.current = f.box.state;
  f.box.stop(); await pending;
  assert.equal(f.controllers[0].signal.aborted, true);
  assert.equal(f.box.queueRef.current[0].paused, true); assert.equal(f.users().length, 0);
  f.release();
});

test('运行阶段停止仍取消请求和待确认，不改成准备取消', () => {
  const f = fixture(); const controller = new AbortController(); let published = 0;
  f.box.runsRef.current.set('work:one', { controller, stream: { flush() {}, close() {} }, activity: { publish: () => published++ }, retryWaits: new Map([['one', {}]]) });
  f.box.stop();
  assert.equal(controller.signal.aborted, true); assert.equal(published, 1);
  assert.equal(f.log.filter(item => item.type === 'ABORT_CONFIRMATIONS').length, 1);
  assert.equal(f.box.runsRef.current.get('work:one').retryWaits.size, 0);
});

test('后台管理使用真实发送生命周期停止，等待准备取消并收尾', async () => {
  const f = fixture();
  const pending = f.box.send(); await awaitEntered(f.entered, pending);
  const work = f.box.backgroundWork.getSnapshot().work;
  assert.equal(work.length, 1);
  const runtime = { controller: f.controllers[0], stream: { flush() {}, close() {} },
    activity: { publish() {} }, retryWaits: new Map([['wait', {}]]) };
  f.box.runsRef.current.set('work:one', runtime);
  f.box.backgroundWork.stop(work[0].id);
  assert.equal(runtime.controller.signal.aborted, true);
  assert.equal(runtime.retryWaits.size, 0);
  await pending;
  assert.equal(f.box.backgroundWork.getSnapshot().work.length, 0);
  assert.equal(f.users().length, 0);
  f.release();
});

test('停止入口在本会话准备及执行时可见，其他会话和空闲时不显示', () => {
  let button;
  function visit(node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && node.attributes.properties.some(item =>
        ts.isJsxAttribute(item) && item.name.getText(ast) === 'aria-label'
        && item.initializer?.getText(ast) === '"停止当前任务"')) button = node;
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(button);
  let expression = button;
  while (expression && !ts.isJsxExpression(expression)) expression = expression.parent;
  assert.ok(expression && ts.isBinaryExpression(expression.expression));
  const condition = expression.expression.left.getText(ast);
  for (const [activeRunInSession, preparingTurnInSession, generatingInSession, expected] of [[false, true, false, true], [true, false, false, true], [false, false, true, true], [false, false, false, false]]) {
    assert.equal(Boolean(vm.runInNewContext(condition, { activeRunInSession, preparingTurnInSession, generatingInSession })), expected);
  }
});
