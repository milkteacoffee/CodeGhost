import assert from 'node:assert/strict';
import fs from 'node:fs';

const memory = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  },
});

const { reducer, initialState, getLatestSession } = await import(`../store/store?session-routing=${Date.now()}`);
const session = (id: string, completedAt?: string) => ({
  id,
  title: id,
  model: 'model',
  time: '',
  status: 'done' as const,
  completedAt,
  badge: ['done', '已完成'] as [string, string],
  meta: '',
  chips: [],
  messages: [{ t: 'user' as const, text: `seed-${id}` }],
  files: [],
});

const newest = getLatestSession([
  session('work-old', '2026-01-01T00:00:00.000Z'),
  session('work-new', '2026-02-01T00:00:00.000Z'),
]);
assert.equal(newest?.id, 'work-new', '启动恢复最新活动会话');

const switchedState = {
  ...initialState,
  sessionId: 'work-visible',
  sessions: { work: [session('work-visible'), session('work-running')] },
};
const withReply = reducer(switchedState, {
  type: 'APPEND_SESSION_MESSAGE',
  payload: { mode: 'work', id: 'work-running', message: { t: 'text', text: 'background result' } },
});
assert.equal(withReply.sessions.work.find(item => item.id === 'work-running')?.messages.at(-1)?.text, 'background result');
assert.equal(withReply.sessions.work.find(item => item.id === 'work-visible')?.messages.length, 1, '后台结果不得写入当前可见的其它会话');

const streaming = reducer(withReply, {
  type: 'SET_SESSION_STREAM',
  payload: { mode: 'work', id: 'work-running', streamText: 'partial text' },
});
assert.equal(streaming.sessions.work.find(item => item.id === 'work-running')?.streamText, 'partial text');

const chat = fs.readFileSync('src/components/Chat.tsx', 'utf8');
const sidebar = fs.readFileSync('src/components/Sidebar.tsx', 'utf8');
assert(chat.includes("type: 'APPEND_SESSION_MESSAGE") && chat.includes("type: 'SET_SESSION_STREAM'"));
assert(chat.includes('visibleSessionRef.current') && chat.includes('runsRef.current.set(executionKey, runtime)'));
assert(chat.includes('requestAnimationFrame') && /\}, \[state\.mode, state\.sessionId(?:, firstConversation)?\]\)/.test(chat), '打开会话后定位到最新一条消息');
assert(sidebar.includes('sessionActivityTime') && sidebar.includes('sortNewest'), '会话列表按最新活动时间排序');
assert(!sidebar.includes("['work', 'code']") && !sidebar.includes('Work ·') && !sidebar.includes('Code ·'), '会话已统一为单一工作模式');

console.log('session routing smoke: passed');
