import assert from 'node:assert/strict';
import type { Message, Session, SessionMemory } from '../data/types';
import { initialState, reducer } from '../store/store';
import {
  cancelInactiveCompactions, prepareSessionCompaction, recordCompactionFailure, startSessionCompaction,
} from '../api/sessionCompaction';
import { buildSessionMemory, mechanicalFold, canRefineSessionMemory } from '../api/sessionMemory';
import { estimateConversationTokens, exceedsContextInputBudget } from '../api/agentContextWindow';
import { sessionHistory } from '../api/sessionHistory';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionMemoryNotice } from '../components/SessionMemoryNotice';

Object.assign(globalThis, { React });
const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });

const failed = recordCompactionFailure(undefined, 200);
assert.equal(canRefineSessionMemory(201, failed), false);
assert.equal(canRefineSessionMemory(219, failed), false);
assert.equal(canRefineSessionMemory(220, failed), true);
const failedTwice = recordCompactionFailure(failed, 220);
assert.equal(canRefineSessionMemory(259, failedTwice), false);
assert.equal(canRefineSessionMemory(260, failedTwice), true);
const recovered = buildSessionMemory(failedTwice, '已恢复', 260, 12, false);
assert.equal(recovered.failedAtTurn, undefined);
assert.equal(recovered.failureCount, undefined);
assert.equal(exceedsContextInputBudget(130_000, 200_000), false, '历史占 65% 不提前整理');
assert.equal(exceedsContextInputBudget(170_000, 200_000), false, '历史占 85% 不提前整理');
assert.equal(exceedsContextInputBudget(200_000, 200_000), false, '恰好放得下');
assert.equal(exceedsContextInputBudget(200_001, 200_000), true, '只在预计放不下时整理');
assert.equal(exceedsContextInputBudget(Infinity, 200_000), false);

const messages: Message[] = Array.from({ length: 400 }, (_, index) => ({
  t: index % 2 ? 'text' : 'user', text: `MARK${index} 本轮线索`,
}));
const input = { messages, turnCount: 200, historyTokens: estimateConversationTokens(sessionHistory(messages)) + 5, inputBudget: 2_000, pendingTokens: 5 };
const started = performance.now();
const prepared = prepareSessionCompaction(input);
assert.ok(performance.now() - started < 2_000);
assert.equal(prepared.messages, messages, '压缩不能移除本地原始消息');
assert.ok(prepared.foldedCount > 0 && prepared.foldedCount < messages.length);
assert.equal(prepared.memory?.coveredMessages, prepared.foldedCount);
assert.equal(prepared.memory?.turnAt, 200);
assert.equal(prepared.memory?.degraded, true);
assert.match(renderToStaticMarkup(createElement(SessionMemoryNotice, { memory: prepared.memory })), /当前使用本地摘录/);
assert.match(renderToStaticMarkup(createElement(SessionMemoryNotice, { memory: recovered })), /不等于验证通过/);
assert.match(renderToStaticMarkup(createElement(SessionMemoryNotice, { memory: failed })), /原始历史已保留/);
assert.equal(renderToStaticMarkup(createElement(SessionMemoryNotice, {})), '');
assert.match(prepared.memory!.text, /机械折叠/);
assert.match(prepared.memory!.text, /MARK0 /);
assert.ok(prepared.memory!.text.includes('MARK' + (prepared.foldedCount - 1) + ' '));
assert.match(prepared.memory!.text, /不能视为不存在或已处理/);
assert.ok(mechanicalFold('旧记忆'.repeat(2_000), messages.map(message => message.text!)).length <= 6_000);

let extracted = 0;
let memory: SessionMemory | undefined;
for (let turnCount = 200; turnCount <= 270; turnCount += 1) {
  const result = prepareSessionCompaction({ ...input, memory, turnCount }, () => {
    extracted += 1;
    throw new Error('记录提取失败');
  });
  memory = result.memory;
  assert.equal(result.messages, messages, '外层失败不得丢原历史');
}
assert.equal(extracted, 3, '连续失败只在200/220/260轮尝试，不随每轮增长');
assert.equal(memory?.failureCount, 3);

const session = { id: 'compact-test', messages: prepared.messages, memory: prepared.memory } as Session;
const current = { ...initialState, sessions: { work: [session] } };
const base = {
  sessionId: session.id, expected: prepared.memory!, records: prepared.records!,
  route: { providerId: 'qwen', model: 'test' },
};
let state = current;
const complete = (next: SessionMemory) => {
  state = reducer(state, { type: 'COMPLETE_SESSION_COMPACTION', payload: {
    id: session.id, expected: prepared.memory!, memory: next,
  } });
};
let resolveBackground!: (result: { text: string; degraded: boolean }) => void;
const background = startSessionCompaction({ ...base, complete }, () => new Promise(resolve => { resolveBackground = resolve; }));
assert.equal(state.sessions.work[0].memory?.degraded, true);
resolveBackground({ text: '模型完成整理', degraded: false });
await background;
assert.equal(state.sessions.work[0].memory?.degraded, undefined);
assert.equal(state.sessions.work[0].memory?.foldedMessages, prepared.foldedCount);
assert.equal(state.sessions.work[0].memory?.text, '模型完成整理');

for (const changed of [
  { ...current, sessions: { work: [] } },
  { ...current, sessions: { work: [{ ...session, archivedAt: '2026-09-19' }] } },
  { ...current, sessions: { work: [{ ...session, memory: { ...prepared.memory!, turnAt: 250 } }] } },
  { ...current, sessions: { work: [{ ...session, memory: { ...prepared.memory!, text: '手动更新' } }] } },
]) {
  state = changed;
  await startSessionCompaction({ ...base, complete }, async () => ({ text: '过期结果', degraded: false }));
  assert.equal(state, changed, '删除、归档或新记忆不得被过期结果覆盖');
}

state = current;
await startSessionCompaction({ ...base, complete }, async () => { throw new Error('压缩失败'); });
assert.equal(state.sessions.work[0].memory?.degraded, true);
assert.equal(state.sessions.work[0].memory?.failedAtTurn, 200);
assert.equal(canRefineSessionMemory(201, state.sessions.work[0].memory), false);

let completions = 0;
let oldResolve!: (result: { text: string; degraded: boolean }) => void;
let oldSignal: AbortSignal | undefined;
const old = startSessionCompaction({ ...base, complete: () => { completions += 1; } }, (_previous, _records, options) => {
  oldSignal = options.signal;
  return new Promise(resolve => { oldResolve = resolve; });
});
await startSessionCompaction({ ...base, complete: () => { completions += 1; } }, async () => ({ text: '新压缩', degraded: false }));
assert.equal(oldSignal?.aborted, true);
oldResolve({ text: '旧压缩', degraded: false });
await old;
assert.equal(completions, 1, '同会话新任务取消旧压缩且丢弃迟到结果');

const deleted = startSessionCompaction({ ...base, complete: () => { completions += 1; } }, (_previous, _records, options) => {
  oldSignal = options.signal;
  return new Promise(resolve => { oldResolve = resolve; });
});
cancelInactiveCompactions([]);
assert.equal(oldSignal?.aborted, true);
oldResolve({ text: '已删除', degraded: false });
await deleted;
assert.equal(completions, 1);
console.log('PASS 采样预算、失败退避、规模触发、同步机械折叠、后台替换、取消与过期结果原子保护');
