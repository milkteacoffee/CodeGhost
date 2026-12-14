import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextEpochScope, createContextEpochTracker, restoreContextEpoch } from '../api/contextEpoch';
const binding = { sessionId: 'epoch-fixture', workspace: 'D:/fixture/project' };
const event = { committed: true, reason: 'automatic-window' as const, droppedMessages: 4, beforeTokens: 9000, afterTokens: 2000 };
const id = 'ee065535-a700-41cb-a742-43ecf5af6954';
const nextId = '17897fb7-21e8-444e-91dd-fbf2271f3531';
const fixed = { now: () => 1, id: () => id };
test('作用域复用现有Windows身份，匿名及跨项目不能借用旧元数据', () => {
  assert.equal(contextEpochScope(binding), contextEpochScope({ ...binding, workspace: 'd:\\FIXTURE\\project' }));
  assert.notEqual(contextEpochScope(binding), contextEpochScope({ ...binding, workspace: 'D:/different' }));
  assert.notEqual(contextEpochScope(binding), contextEpochScope({ ...binding, sessionId: 'another' }));
  for (const value of [{}, { sessionId: 'x' }, { workspace: binding.workspace }, { ...binding, workspace: '' }]) assert.equal(contextEpochScope(value), undefined);
});
test('测量、失败和未改变窗口不创建epoch，实际提交才生成身份', () => {
  let calls = 0; const tracker = createContextEpochTracker(binding, undefined, { ...fixed, id: () => { calls++; return id; } });
  assert.equal(tracker.commit({ ...event, committed: false }), undefined);
  assert.equal(tracker.commit({ ...event, droppedMessages: 0 }), undefined);
  assert.equal(calls, 0);
  const value = tracker.commit(event)!; assert.equal(calls, 1); assert.equal(value.id, id); assert.equal(value.sequence, 1);
  assert.equal(value.scopeDigest, contextEpochScope(binding));
  assert.equal(tracker.commit({ ...event, committed: false })?.id, id);
});
test('记录真实低效摘要，不用Token缩短推断或筛掉压缩事件', () => {
  const tracker = createContextEpochTracker(binding, undefined, fixed);
  const value = tracker.commit({ ...event, reason: 'manual-summary', beforeTokens: 100, afterTokens: 200 })!;
  assert.equal(value.beforeTokens, 100); assert.equal(value.afterTokens, 200);
  const restore = restoreContextEpoch(JSON.parse(JSON.stringify(value)), contextEpochScope(binding));
  assert.deepEqual(restore, value);
});
test('摘要提交可跨JSON恢复，同作用域计数续增但不读取提示词或文件', () => {
  const seed = createContextEpochTracker(binding, undefined, fixed).commit(event)!;
  const tracker = createContextEpochTracker(binding, JSON.parse(JSON.stringify(seed)), { now: () => 2, id: () => nextId });
  const value = tracker.commit({ ...event, reason: 'manual-reset' })!;
  assert.equal(value.sequence, 2); assert.equal(value.id, nextId); assert.equal(value.createdAt, 2);
  assert.equal(seed.sequence, 1);
  const copy = tracker.read()!; copy.sequence = 999; assert.equal(tracker.read()?.sequence, 2);
});
test('遗留、损坏和其他会话元数据保持未知，未知字段不进入持久记录', () => {
  const seed = createContextEpochTracker(binding, undefined, fixed).commit(event)!;
  assert.equal(restoreContextEpoch({ ...seed, id: 'bad' }), undefined);
  assert.equal(restoreContextEpoch({ ...seed, sequence: 0 }), undefined);
  assert.equal(restoreContextEpoch({ ...seed, droppedMessages: 0 }), undefined);
  assert.equal(restoreContextEpoch({ ...seed, beforeTokens: Infinity }), undefined);
  assert.equal(restoreContextEpoch({ ...seed, reason: 'input-shortened' }), undefined);
  assert.equal(createContextEpochTracker({ ...binding, sessionId: 'other' }, seed).read(), undefined);
  assert.equal(createContextEpochTracker(binding, { ...seed, revision: 0 }).read(), undefined);
  assert.deepEqual(restoreContextEpoch({ ...seed, password: 'synthetic-extra-field', prompt: 'never-copy' }), seed);
});
test('UUID或时钟失败清除旧身份，不为诊断失败触发其他工作', () => {
  const seed = createContextEpochTracker(binding, undefined, fixed).commit(event)!;
  for (const dependencies of [{ now: () => NaN, id: () => id }, { now: () => 2, id: () => id }, { now: () => 2, id: () => 'bad' }, { now: () => 2, id: () => { throw new Error('synthetic unavailable'); } }]) {
    const tracker = createContextEpochTracker(binding, seed, dependencies);
    assert.equal(tracker.commit(event), undefined); assert.equal(tracker.read(), undefined);
  }
});
test('安全整数上限后不在同一运行里回绕到序号1', () => {
  const seed = createContextEpochTracker(binding, undefined, fixed).commit(event)!;
  const tracker = createContextEpochTracker(binding, { ...seed, sequence: Number.MAX_SAFE_INTEGER }, fixed);
  assert.equal(tracker.commit(event), undefined); assert.equal(tracker.commit(event), undefined);
});
test('后台摘要实际替换可不再删除新消息，仍记录独立提交事件', () => {
  const tracker = createContextEpochTracker(binding, undefined, fixed);
  const value = tracker.commit({ ...event, droppedMessages: 0, reason: 'background-summary' })!;
  assert.equal(value.reason, 'background-summary'); assert.equal(value.droppedMessages, 0);
  assert.deepEqual(restoreContextEpoch(value), value);
});
