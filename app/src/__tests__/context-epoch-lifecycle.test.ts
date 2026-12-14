import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session, SessionMemory } from '../data/types';
import { createContextEpochTracker, sessionContextEpoch } from '../api/contextEpoch';
import { prepareSessionTurn } from '../api/sessionTurn';
import { compactSavedSession } from '../api/sessionCompact';
import { canCompleteSessionCompaction } from '../api/sessionCompaction';
import { serializeSessionStorage } from '../api/sessionPersistence';
import { initialState, reducer } from '../store/store';

const storage = new Map<string, string>();
Object.assign(globalThis, { window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key),
} });
function fixture(): Session {
  return { id: crypto.randomUUID(), workspacePath: 'D:/epoch-fixture', title: '合成会话', model: 'fixture', time: '',
    status: 'done', badge: ['ok', '完成'], chips: [], files: [], meta: '', turnCount: 12,
    messages: Array.from({ length: 12 }, (_, index) => [
      { t: 'user' as const, id: 'u' + index, text: '合成需求' + 'a'.repeat(1000) },
      { t: 'text' as const, id: 'a' + index, text: '合成回复' + 'b'.repeat(5000) },
    ]).flat() };
}
const event = { committed: true, reason: 'automatic-window' as const, droppedMessages: 2, beforeTokens: 5000, afterTokens: 1000 };
const seed = (session: Session) => createContextEpochTracker({ sessionId: session.id, workspace: session.workspacePath }).commit(event)!;

test('会话自动整理与身份在同一保存patch提交，失败摘要保留机械整理身份和原文', async () => {
  const session = fixture();
  const original = JSON.stringify(session);
  const patches: Partial<Session>[] = [];
  const turn = await prepareSessionTurn({ text: '继续' }, { session, providerId: 'fixture', model: 'fixture', maxContextTokens: 12000 },
    { persist: patch => { patches.push(patch); }, compact: async () => ({ text: '', degraded: true }) });
  assert.ok(turn.memory && turn.contextEpoch);
  assert.equal(turn.contextEpoch.sequence, 1);
  assert.equal(turn.contextEpoch.reason, 'automatic-summary');
  assert.ok(turn.contextEpoch.beforeTokens > turn.contextEpoch.afterTokens);
  assert.ok(patches.some(patch => patch.memory && patch.contextEpoch?.id === turn.contextEpoch!.id));
  assert.equal(JSON.stringify(session), original);
});

test('保存失败及预先取消不接纳新持久身份，不追加摘要请求', async () => {
  const session = fixture(); session.contextEpoch = seed(session);
  const before = JSON.stringify(session); let requests = 0;
  const context = { session, providerId: 'fixture', model: 'fixture', maxContextTokens: 12000 };
  await assert.rejects(prepareSessionTurn({ text: '继续' }, context, {
    persist: patch => { if (patch.memory) throw new Error('synthetic storage failure'); },
    compact: async () => { requests++; return { text: '不应调用', degraded: false }; },
  }), /synthetic storage failure/);
  const controller = new AbortController(); controller.abort(new Error('synthetic cancellation'));
  await assert.rejects(prepareSessionTurn({ text: '继续' }, { ...context, signal: controller.signal }, {
    persist: () => assert.fail('取消后不得提交'),
  }), /synthetic cancellation/);
  assert.equal(requests, 0); assert.equal(JSON.stringify(session), before);
});

test('手动摘要和重置只返回候选身份，不变更原会话；模型失败不生成候选', async () => {
  for (const reset of [false, true]) {
    const session = fixture(); session.contextEpoch = seed(session);
    const before = JSON.stringify(session);
    const result = await compactSavedSession(session, { providerId: 'fixture', model: 'fixture', apiKey: 'synthetic',
      keepRecent: 2, reset }, async () => ({ text: '合成摘要' }));
    assert.ok(result.memory && result.foldedCount > 0);
    assert.equal(result.contextEpoch?.sequence, 2);
    assert.equal(result.contextEpoch?.reason, reset ? 'manual-reset' : 'manual-summary');
    assert.ok(result.contextEpoch!.beforeTokens > result.contextEpoch!.afterTokens);
    assert.equal(JSON.stringify(session), before);
    await assert.rejects(compactSavedSession(session, { providerId: 'fixture', model: 'fixture', apiKey: 'synthetic' },
      async () => { throw new Error('synthetic summary failure'); }), /synthetic summary failure/);
    assert.equal(JSON.stringify(session), before);
  }
});

test('较新的窗口提交使迟到后台摘要失效，即使记忆版本仍相同', () => {
  const session = fixture(); const epoch = seed(session);
  const memory: SessionMemory = { text: '合成记忆', turnAt: 2, updatedAt: '2026-12-12T00:00:00.000Z', foldedMessages: 1, degraded: true };
  session.memory = memory; session.contextEpoch = epoch;
  assert.equal(canCompleteSessionCompaction(session, memory, epoch.id), true);
  session.contextEpoch = createContextEpochTracker({ sessionId: session.id, workspace: session.workspacePath }, epoch).commit(event);
  assert.equal(canCompleteSessionCompaction(session, memory, epoch.id), false);
  assert.equal(canCompleteSessionCompaction(session, memory), true, '旧调用仍沿用原记忆守卫');
});

test('序列化只保留本会话工作区的标量身份，克隆或项目变化后不复活旧身份', () => {
  const session = fixture(); session.contextEpoch = seed(session);
  const parsed = JSON.parse(serializeSessionStorage({ work: [session] })).work[0] as Session;
  assert.deepEqual(sessionContextEpoch(parsed), session.contextEpoch);
  for (const changed of [{ ...session, id: 'copied' }, { ...session, workspacePath: 'D:/other' }]) {
    assert.equal(sessionContextEpoch(changed), undefined);
    assert.equal(JSON.parse(serializeSessionStorage({ work: [changed] })).work[0].contextEpoch, undefined);
  }
  const damaged = { ...session, contextEpoch: { ...session.contextEpoch!, prompt: 'synthetic-private-content' } };
  assert.ok(!serializeSessionStorage({ work: [damaged] }).includes('synthetic-private-content'));
});

test('生产store拒绝迟到摘要，新记忆及身份必须一起更新', () => {
  const session = fixture(); const epoch = seed(session);
  const memory: SessionMemory = { text: '机械折叠', turnAt: 2, updatedAt: '2026-12-12T00:00:00.000Z', foldedMessages: 1, degraded: true };
  session.memory = memory; session.contextEpoch = epoch;
  const nextEpoch = createContextEpochTracker({ sessionId: session.id, workspace: session.workspacePath }, epoch).commit({ ...event, reason: 'background-summary', droppedMessages: 0 })!;
  const state = { ...initialState, sessions: { ...initialState.sessions, work: [session] } };
  const action = { type: 'COMPLETE_SESSION_COMPACTION' as const, payload: { id: session.id, expected: memory,
    memory: { ...memory, text: '模型摘要', degraded: false }, epochId: epoch.id, contextEpoch: nextEpoch } };
  const updated = reducer(state, action);
  assert.equal(updated.sessions.work[0].contextEpoch?.id, nextEpoch.id);
  assert.equal(updated.sessions.work[0].memory?.text, '模型摘要');
  const advanced = { ...state, sessions: { ...state.sessions, work: [{ ...session, contextEpoch: nextEpoch }] } };
  assert.equal(reducer(advanced, action), advanced);
});
