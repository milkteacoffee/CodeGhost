import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBackgroundWorkStore } from '../api/backgroundWork';

const input = { kind: 'conversation' as const, title: '测试任务', workspacePath: 'D:/fixture', mode: 'work' as const, sessionId: 'session-fixture' };

test('真实生命周期登记、稳定快照、通知、元数据和独立收尾', () => {
  const store = createBackgroundWorkStore();
  let notifications = 0;
  const unsubscribe = store.subscribe(() => notifications++);
  assert.equal(store.getSnapshot(), store.getSnapshot());
  const first = store.begin(input, () => {});
  const second = store.begin(input, () => {});
  assert.equal(store.getSnapshot().work.length, 2);
  assert.notEqual(store.getSnapshot().work[0].id, store.getSnapshot().work[1].id);
  first.update({ title: '准备完成', workspacePath: 'D:/resolved' });
  assert.equal(store.getSnapshot().work[0].title, '准备完成');
  assert.equal(store.getSnapshot().work[0].workspacePath, 'D:/resolved');
  assert.ok(store.getSnapshot().work[0].startedAt > 0);
  first(); first(); first.update({ title: '不能复活' });
  assert.equal(store.getSnapshot().work.length, 1);
  assert.equal(notifications, 4);
  unsubscribe(); second();
  assert.equal(notifications, 4);
  assert.equal(store.getSnapshot().work.length, 0);
});

test('停止请求去重且等待执行器收尾，不把abort等同完成', () => {
  const store = createBackgroundWorkStore();
  let stops = 0;
  const finish = store.begin(input, () => { stops++; });
  const id = store.getSnapshot().work[0].id;
  store.stop(id); store.stop(id); store.stop('不存在');
  assert.equal(stops, 1);
  assert.equal(store.getSnapshot().work[0].stopping, true);
  assert.throws(() => store.acquireUpdate(), /还有任务/);
  finish(); store.stop(id);
  assert.equal(store.getSnapshot().work.length, 0);
});

test('停止失败可重试，取消回调同步完成不会复活记录', () => {
  const store = createBackgroundWorkStore();
  let fail = true;
  const finish = store.begin(input, () => { if (fail) { throw new Error('停止未确认'); } finish(); });
  const id = store.getSnapshot().work[0].id;
  assert.throws(() => store.stop(id), /停止未确认/);
  assert.equal(store.getSnapshot().work[0].stopping, false);
  fail = false; store.stop(id);
  assert.equal(store.getSnapshot().work.length, 0);
});

test('更新互斥阻止检查后启动；失败释放幂等，不影响后续工作', () => {
  const store = createBackgroundWorkStore();
  const release = store.acquireUpdate();
  assert.equal(store.getSnapshot().updating, true);
  assert.throws(store.assertCanStart, /更新重启/);
  assert.throws(() => store.begin(input, () => {}), /更新重启/);
  assert.throws(() => store.acquireUpdate(), /更新重启/);
  release(); release();
  assert.equal(store.getSnapshot().updating, false);
  const finish = store.begin(input, () => {}); finish();
  assert.equal(store.getSnapshot().work.length, 0);
});
