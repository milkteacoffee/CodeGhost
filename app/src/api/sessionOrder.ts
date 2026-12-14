import type { Session } from '../data/types';
import { sessionWorkspaceKey } from './sessionWorkspace';

/** 同项目内的用户排序持久化在会话本身，桌面与 IDE 使用相同规则。 */
export function moveSessionBefore(sessions: readonly Session[], id: string, targetId: string): Session[] {
  const source = sessions.find(session => session.id === id), target = sessions.find(session => session.id === targetId);
  if (!source || !target || source === target || source.status === 'run' || target.status === 'run' || source.archivedAt || target.archivedAt
    || sessionWorkspaceKey(source.workspacePath ?? '') !== sessionWorkspaceKey(target.workspacePath ?? '')) throw new Error('移动目标无效');
  const root = sessionWorkspaceKey(source.workspacePath ?? '');
  const ordered = sessions.filter(session => !session.archivedAt && sessionWorkspaceKey(session.workspacePath ?? '') === root)
    .sort((a, b) => (a.listOrder ?? Number.MAX_SAFE_INTEGER) - (b.listOrder ?? Number.MAX_SAFE_INTEGER)
      || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  ordered.splice(ordered.indexOf(source), 1); ordered.splice(ordered.indexOf(target), 0, source);
  const positions = new Map(ordered.map((session, index) => [session.id, index]));
  return sessions.map(session => positions.has(session.id) ? { ...session, listOrder: positions.get(session.id) } : session);
}
