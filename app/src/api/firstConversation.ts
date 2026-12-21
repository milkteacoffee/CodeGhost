import type { Session } from '../data/types';
import { workspacePathKey } from './workspacePreferences';

export function workspaceDisplayName(path: string, paths: readonly string[]): string {
  const key = workspacePathKey(path);
  const others = [...new Set(paths.map(workspacePathKey))].filter(candidate => candidate && candidate !== key);
  const parts = path.split(/[\\/]/).filter(Boolean);
  for (let size = 1; size < parts.length; size++) {
    const name = parts.slice(-size).join('/');
    if (!others.some(candidate => candidate.endsWith('/' + name.toLocaleLowerCase()))) return name;
  }
  return path;
}

type ConversationState = { sessionId: string; sessions: { work: readonly Session[] } };

/** 历史列表可以手动排序，优先按最近一次任务时间找回对话。 */
export function latestConversation(sessions: readonly Session[]): Session | undefined {
  let latest: Session | undefined;
  let latestTime = -1;
  for (const session of sessions) {
    if (session.archivedAt || !session.messages.length) continue;
    const time = Math.max(Date.parse(session.completedAt ?? '') || 0, Date.parse(session.startedAt ?? '') || 0);
    if (time > latestTime) { latest = session; latestTime = time; }
  }
  return latest;
}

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
  if (!input.workspacePath.trim()) return input.kind === 'project' ? '打开已有项目文件夹后即可开始，当前输入会保留。' : '选择保存位置后即可开始，当前输入会保留。';
  if (!input.model.trim()) return '选择并连接一个模型后即可开始，当前输入会保留。';
  return '';
}
