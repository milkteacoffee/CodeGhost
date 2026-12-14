import type { Session } from '../data/types';

type ConversationState = { sessionId: string; sessions: { work: readonly Session[] } };

export function hasConversationHistory(state: Pick<ConversationState, 'sessions'>): boolean {
  return state.sessions.work.some(session => session.messages.length > 0 || session.status === 'run' || Boolean(session.archivedAt));
}

/** 侧栏同时承载新建、自动化和技能入口；没有历史也保留分组导航。 */
export function isConversationSidebarAvailable(_state: ConversationState): boolean {
  return true;
}

export function isFirstConversation(state: ConversationState): boolean {
  if (!state.sessionId) return true;
  const current = state.sessions.work.find(session => session.id === state.sessionId);
  return !current || !current.archivedAt && current.status !== 'run' && current.messages.length === 0;
}

export function newConversationSetupIssue(input: { kind: 'default' | 'project'; workspacePath: string; model: string }): string {
  if (!input.workspacePath.trim()) return input.kind === 'project' ? '请先选择已有项目文件夹，再选择模型开始项目对话。' : '请先选择本次对话的保存位置，再选择模型开始对话。';
  if (!input.model.trim()) return '请先选择并连接一个模型，输入的内容会保留。';
  return '';
}
