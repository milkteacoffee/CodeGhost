import type { Session } from '../data/types';
import { sessionWorkspaceKey } from './sessionWorkspace';

/** 续聊先同步再取当前会话；切换、删除、归档、异端执行或项目改绑均不得沿用旧快照。 */
export async function synchronizeConversationContinuation(options: {
  source: Session; refresh: () => Promise<void>; current: () => Session | undefined; unchanged: () => boolean;
}): Promise<Session> {
  await options.refresh();
  if (!options.unchanged()) throw new Error('同步期间对话或输入已变化，请重新发送；草稿已保留');
  const session = options.current();
  if (!session || session.id !== options.source.id) throw new Error('此会话已在另一端删除，请刷新历史；输入已保留');
  if (session.archivedAt) throw new Error('此会话已归档，请先恢复后续聊');
  if (session.status === 'run') throw new Error('此会话正在插件或其他窗口执行，请等待结束后续聊');
  if (sessionWorkspaceKey(session.workspacePath || '') !== sessionWorkspaceKey(options.source.workspacePath || '')) {
    throw new Error('会话项目已在另一端改变，请重新打开会话后续聊');
  }
  return session;
}
