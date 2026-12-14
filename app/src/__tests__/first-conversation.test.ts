import assert from 'node:assert/strict';
import test from 'node:test';
import type { Session } from '../data/types';
import { hasConversationHistory, isConversationSidebarAvailable, isFirstConversation, newConversationSetupIssue } from '../api/firstConversation';

const savedSession: Session = {
  id: 'saved', title: '旧对话', model: 'fixture', time: '', status: 'done',
  badge: ['done', '完成'], meta: '', chips: [], messages: [], files: [],
};

test('新草稿居中且不修改历史，不读取模型或凭据', () => {
  const state = { sessionId: '', sessions: { work: [] } };
  assert.equal(isFirstConversation(state), true);
  assert.deepEqual(state, { sessionId: '', sessions: { work: [] } });
});

test('已有其他历史也不影响新草稿居中，仅当前会话内容决定布局', () => {
  for (const session of [savedSession, { ...savedSession, archivedAt: '2026-10-28' }]) {
    assert.equal(isFirstConversation({ sessionId: '', sessions: { work: [session] } }), true);
  }
  assert.equal(isFirstConversation({ sessionId: 'missing', sessions: { work: [] } }), true);
  assert.equal(isFirstConversation({ sessionId: savedSession.id, sessions: { work: [savedSession] } }), true);
  for (const current of [{ ...savedSession, messages: [{ t: 'user' as const, text: '已发送' }] }, { ...savedSession, status: 'run' as const }, { ...savedSession, archivedAt: '2026-11-04' }]) {
    assert.equal(isFirstConversation({ sessionId: current.id, sessions: { work: [current] } }), false);
  }
});

test('位置和模型均有效才可开始，普通入口与已有项目入口提示不同', () => {
  for (const kind of ['default', 'project'] as const) {
    assert.match(newConversationSetupIssue({ kind, workspacePath: ' ', model: 'fixture' }), kind === 'project' ? /已有项目/ : /保存位置/);
    assert.match(newConversationSetupIssue({ kind, workspacePath: 'D:/fixture/project', model: ' ' }), /选择并连接一个模型/);
    assert.equal(newConversationSetupIssue({ kind, workspacePath: 'D:/fixture/project', model: 'fixture' }), '');
  }
});

test('输入居中仅由当前对话决定，不改变侧栏折叠偏好', () => {
  for (const sidebarCollapsed of [false, true]) {
    for (const reviewCollapsed of [false, true]) {
      const state = { sessionId: '', sessions: { work: [savedSession] }, sidebarCollapsed, reviewCollapsed };
      assert.equal(isFirstConversation(state), true);
      assert.equal(isFirstConversation({ ...state, sessionId: 'missing' }), true);
      for (const current of [savedSession, { ...savedSession, messages: [{ t: 'user' as const, text: '已发送' }] },
        { ...savedSession, status: 'run' as const }, { ...savedSession, archivedAt: '2026-11-08' }]) {
        const draft = !current.archivedAt && current.status !== 'run' && current.messages.length === 0;
        assert.equal(isFirstConversation({ ...state, sessionId: current.id, sessions: { work: [current] } }), draft);
      }
      assert.equal(state.sidebarCollapsed, sidebarCollapsed);
      assert.equal(state.reviewCollapsed, reviewCollapsed);
    }
  }
});

test('无历史、空草稿或已有记录都保留侧栏，不把空草稿当成历史', () => {
  for (const session of [
    { ...savedSession, messages: [{ t: 'user' as const, text: '已发送' }] },
    { ...savedSession, workspaceKind: 'project' as const, messages: [{ t: 'agent' as const, text: '项目历史' }] },
    { ...savedSession, archivedAt: '2026-11-12' },
    { ...savedSession, status: 'run' as const },
  ]) {
    const state = { sessionId: '', sessions: { work: [session] } };
    assert.equal(isFirstConversation(state), true);
    assert.equal(hasConversationHistory(state), true);
    assert.equal(isConversationSidebarAvailable(state), true);
    assert.equal(isConversationSidebarAvailable({ ...state, sessionId: session.id }), true);
  }
  for (const work of [[], [savedSession]]) {
    const state = { sessionId: '', sessions: { work } };
    assert.equal(hasConversationHistory(state), false);
    assert.equal(isConversationSidebarAvailable(state), true);
    assert.equal(isConversationSidebarAvailable({ ...state, sessionId: 'missing' }), true);
  }
});
