import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '../data/types';
const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
const { initialState, reducer } = await import('../store/store');
const session = (id: string): Session => ({ id, title: id, model: 'fixture', time: '', status: 'done', badge: ['done', '已完成'], meta: '', messages: [], files: [], chips: [] });

test('历史三方合并不能把修订元数据放入会话数组，超时收尾后的队列遍历可继续', () => {
  const one = session('one'), two = session('two');
  const previous = JSON.stringify({ work: [one] });
  const running = { ...one, status: 'run' as const, streamThinking: '保留最新摘要' };
  const state = { ...initialState, sessionId: 'one', sessions: { work: [running] } };
  const merged = JSON.stringify({ work: [one, two], historyStore: { revision: 'a'.repeat(64) } });
  const payload = { previous, merged, rejected: false };
  const next = reducer(state, { type: 'REBASE_SAVED_HISTORY', payload });
  assert.equal(payload.rejected, false); assert.equal(next.sessionId, 'one'); assert.equal(next.sessions.work[0].streamThinking, running.streamThinking);
  assert.deepEqual(next.sessions.work.map(item => item.id), ['one', 'two']);
  assert.ok(Object.values(next.sessions).every(Array.isArray));
  assert.doesNotThrow(() => Object.entries(next.sessions).some(([, list]) => list.some(item => item.status === 'run')));
  const ended = reducer(next, { type: 'UPDATE_SESSION', payload: { id: 'one', patch: { status: 'err', meta: '模型超时' } } });
  assert.equal(ended.sessions.work[0].status, 'err');
});

test('损坏修订、会话数据和并发冲突保留当前界面，不抛异常或覆盖草稿', () => {
  const one = session('one'), state = { ...initialState, sessions: { work: [one] }, sessionId: 'one' };
  const previous = JSON.stringify({ work: [one] });
  for (const merged of ['broken', JSON.stringify({ work: [one], historyStore: { revision: 'bad' } }), JSON.stringify({ work: [{ ...one, badge: 1 }] })]) {
    const payload = { previous, merged, rejected: false };
    assert.equal(reducer(state, { type: 'REBASE_SAVED_HISTORY', payload }), state); assert.equal(payload.rejected, true);
  }
  const payload = { previous, merged: JSON.stringify({ work: [{ ...one, title: '远端改名' }] }), rejected: false };
  const edited = { ...state, sessions: { work: [{ ...one, title: '本地改名' }] } };
  assert.equal(reducer(edited, { type: 'REBASE_SAVED_HISTORY', payload }), edited); assert.equal(payload.rejected, true);
});
