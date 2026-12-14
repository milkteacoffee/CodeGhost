import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refactorOperation } from '../api/refactor';
import { getStopUnconfirmed, markStopUnconfirmed } from '../api/executionFailure';

test('正常原生拒绝带结束回执，传输失败及畸形回执保留未知并阻断后续写入', async () => {
  for (const kind of ['ended', 'transport', 'malformed', 'inherited']) {
    const calls: string[] = [];
    const inherited = markStopUnconfirmed(new Error('原始停止事实'), { kind: 'git_stop_unconfirmed', operation: 'native',
      cleanup_timeout_ms: 1, process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: true, kill_error: 'fixture' });
    const invoke = async (_command: string, args: any) => {
      calls.push(args.request.operation);
      if (args.request.operation === 'list_recoveries') return { batches: [], isolations: [] };
      if (kind === 'malformed') return { id: 'another-operation', status: 'committed', cleaned: false };
      if (kind === 'inherited') throw inherited;
      throw new Error(kind === 'ended' ? 'CODEGHOST_REFACTOR_ENDED: parent changed' : 'transport lost');
    };
    (globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
    const workspacePath = 'D:/receipt-' + kind;
    const request = { operation: 'complete_isolation_integration', id: 'owned-operation' };
    const error = await refactorOperation(request, { workspacePath }).then(() => undefined, failure => failure);
    assert.equal(!!getStopUnconfirmed(error), kind !== 'ended');
    if (kind === 'inherited') assert.equal(error, inherited);
    if (kind !== 'ended') {
      await assert.rejects(refactorOperation({ operation: 'rollback_isolation_integration', id: request.id }, { workspacePath }));
      assert.equal(calls.length, 1, '未知的原生操作尚未结束，不能启动回退');
      await assert.rejects(refactorOperation({ operation: 'batch_replace', edits: [], label: 'must not run' }, { workspacePath: workspacePath + '/src' }));
      assert.equal(calls.length, 1, '子目录不能绕过原工作区的未知操作隔离');
      await refactorOperation({ operation: 'list_recoveries' }, { workspacePath });
      assert.equal(calls.length, 2, '仍允许只读核对恢复记录');
    }
  }
});

test('未发送的取消请求不登记为另一个未结束的原生写操作', async () => {
  let calls = 0;
  const invoke = async () => { calls++; return { id: 'owned', status: 'committed', cleaned: false }; };
  (globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
  const controller = new AbortController();
  controller.abort(markStopUnconfirmed(new Error('ancestor stop'), { kind: 'git_stop_unconfirmed', operation: 'ancestor',
    cleanup_timeout_ms: 1, process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: true, kill_error: 'fixture' }));
  const request = { operation: 'complete_isolation_integration', id: 'owned' };
  const workspacePath = 'D:/never-dispatched';
  await assert.rejects(refactorOperation(request, { workspacePath, signal: controller.signal }));
  assert.equal(calls, 0);
  await refactorOperation(request, { workspacePath }); assert.equal(calls, 1);
});
