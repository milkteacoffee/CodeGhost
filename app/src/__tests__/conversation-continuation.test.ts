import test from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from '../data/types';
import { synchronizeConversationContinuation } from '../api/conversationContinuation';
import { sessionHistory } from '../api/sessionHistory';
import { groupConversationSessions } from '../api/sessionGroups';

const source = (): Session => ({ id: 'plugin-one', title: '插件创建的项目对话', workspaceKind: 'project',
  workspacePath: 'D:/fixture/shared', model: 'fixture', status: 'done', badge: ['done', '已回复'], time: '', meta: '',
  files: [], chips: [], messages: [{ t: 'user', text: 'PLUGIN_ORIGINAL_CONTEXT' }, { t: 'text', text: '原结果' }] });

test('PC续聊先同步，再使用插件最终保存的原ID、完整上下文和项目绑定', async () => {
  const before = source(); let current = before; let refreshed = false;
  const latest = await synchronizeConversationContinuation({ source: before, refresh: async () => {
    refreshed = true; current = { ...before, messages: [...before.messages, { t: 'user', text: '插件新增要求' }, { t: 'text', text: 'PLUGIN_FINAL_RESULT' }] };
  }, current: () => current, unchanged: () => true });
  assert.equal(refreshed, true); assert.equal(latest.id, before.id); assert.equal(before.messages.length, 2);
  assert.equal(latest.workspacePath, before.workspacePath); assert.match(JSON.stringify(sessionHistory(latest.messages)), /PLUGIN_FINAL_RESULT/);
  assert.match(JSON.stringify(sessionHistory(latest.messages)), /PLUGIN_ORIGINAL_CONTEXT/);
  assert.equal(groupConversationSessions([latest]).projects[0].sessions[0], latest);
});

test('同步失败、在途切换、删除、异端执行、归档或项目改绑均不发送陈旧上下文', async () => {
  for (const [patch, unchanged, expected] of [
    [undefined, false, /输入已变化/], [null, true, /删除/], [{ id: 'other' }, true, /删除/],
    [{ status: 'run' }, true, /正在插件/], [{ archivedAt: '2026-12-05' }, true, /归档/],
    [{ workspacePath: 'D:/fixture/other' }, true, /项目.*改变/],
  ] as const) {
    await assert.rejects(synchronizeConversationContinuation({ source: source(), refresh: async () => {},
      current: () => patch === null ? undefined : { ...source(), ...patch } as Session, unchanged: () => unchanged }), expected);
  }
  await assert.rejects(synchronizeConversationContinuation({ source: source(), refresh: async () => { throw Error('独立存储故障'); },
    current: source, unchanged: () => true }), /独立存储故障/);
});

test('普通对话保持普通类型，路径规范变化不改变同一项目归属', async () => {
  for (const ordinary of [false, true]) {
    const previous = { ...source(), workspaceKind: ordinary ? 'default' as const : 'project' as const };
    const next = await synchronizeConversationContinuation({ source: previous, refresh: async () => {},
      current: () => ({ ...previous, workspacePath: 'd:\\fixture\\shared\\' }), unchanged: () => true });
    assert.equal(groupConversationSessions([next]).ordinary.length, Number(ordinary));
  }
});
