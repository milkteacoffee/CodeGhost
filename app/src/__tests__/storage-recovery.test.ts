import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStorageRecovery } from '../api/storageRecovery';

test('按键退避、合并回调、等待和成功取消，不占用其他键', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const recovery = createStorageRecovery();
  const busy = new Error('STORAGE_FILE_BUSY');
  const calls: string[] = [];
  assert.equal(recovery.defer('a', busy, () => calls.push('old')), true);
  assert.equal(recovery.defer('a', busy, () => calls.push('latest')), true);
  let waiting = true;
  const wait = recovery.wait(['a']).then(() => { waiting = false; });
  await recovery.wait(['other']);
  assert.equal(waiting, true);
  context.mock.timers.tick(399);
  assert.deepEqual(calls, []);
  context.mock.timers.tick(1);
  await wait;
  assert.deepEqual(calls, ['latest']);
  assert.equal(recovery.defer('a', busy, () => calls.push('cancelled')), true);
  const cancelled = recovery.wait();
  recovery.clear('a');
  await cancelled;
  context.mock.timers.tick(20_000);
  assert.deepEqual(calls, ['latest']);
  recovery.clear('absent');
});

test('重试预算不会被新内容重置；耗尽后停止，手动清理才重新开始', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const recovery = createStorageRecovery();
  let attempts = 0;
  const retry = () => { attempts += 1; };
  for (const delay of [400, 1_000, 2_000, 4_000]) {
    assert.equal(recovery.defer('a', 'STORAGE_REPLACE_DENIED', retry), true);
    context.mock.timers.tick(delay);
    await recovery.wait();
  }
  assert.equal(recovery.defer('a', 'STORAGE_FILE_BUSY', retry), false);
  context.mock.timers.tick(60_000);
  assert.equal(attempts, 4);
  recovery.clear('a');
  assert.equal(recovery.defer('a', 'os error 32', retry), true);
  recovery.clear('a');
  await recovery.wait();
});

test('权限、磁盘满、超限、冲突和未知错误不自动重放，并取消过期定时器', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const recovery = createStorageRecovery();
  const retry = () => assert.fail('不应重试');
  for (const error of [undefined, {}, 'unknown', 'permission denied', 'os error 112',
    'STORAGE_VALUE_TOO_LARGE', 'STORAGE_CONFLICT', 'STORAGE_HISTORY_MERGE_CONFLICT']) {
    recovery.defer('a', 'STORAGE_FILE_BUSY', retry);
    assert.equal(recovery.defer('a', error, retry), false);
    await recovery.wait();
  }
  assert.equal(recovery.defer('b', 'STORAGE_FILE_BUSY', () => {}), true);
  context.mock.timers.tick(400);
  await recovery.wait();
});
