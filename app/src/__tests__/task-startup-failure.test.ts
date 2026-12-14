import assert from 'node:assert/strict';
import test from 'node:test';
import { executionErrorSummary } from '../api/executionLog';
import { presentFailure } from '../api/failurePresentation';

test('本地检查点与存储键故障不再记录为unknown，不输出底层路径或异常正文', () => {
  for (const error of [
    '存储键无效',
    new Error('STORAGE_KEY_INVALID: synthetic-private-path'),
    new AggregateError([new Error('synthetic-secret')], '任务和检查点保存均未完成，已停止后续执行'),
    new Error('中断状态尚未完成持久化'),
  ]) {
    assert.deepEqual(executionErrorSummary(error), { errorCode: 'storage' });
  }
});

test('检查点落盘失败明确提示本地记录问题，供应商网络故障保持独立分类', () => {
  const failure = presentFailure('本轮请求未完成：任务和检查点保存均未完成，已停止后续执行');
  assert.equal(failure.summary, '本地任务记录尚未保存，本轮已暂停。');
  assert.equal(failure.action, 'review');
  assert.equal(executionErrorSummary(new Error('TRANSPORT_NETWORK: synthetic')).errorCode, 'network');
  assert.match(presentFailure('TRANSPORT_NETWORK: synthetic').summary, /连不上厂商服务器/);
});
