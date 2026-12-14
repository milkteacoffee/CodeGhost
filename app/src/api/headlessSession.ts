import type { Session } from '../data/types';
import type { HeadlessRequest } from './headless';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { projectContains, sessionProjectRoot } from './sessionProjectBinding';

export function createHeadlessSession(request: HeadlessRequest, previous?: Session): Session {
  if (previous) {
    if (previous.archivedAt) { throw new Error('已归档会话不能恢复执行'); }
    if (previous.status === 'run') { throw new Error('此对话正在另一端执行，请等待结束或停止后续聊'); }
    const root = sessionProjectRoot(previous);
    const previousKey = sessionWorkspaceKey(previous.workspacePath || '');
    if (previousKey && previousKey === sessionWorkspaceKey(request.workspace)) return structuredClone(previous);
    if (!sessionWorkspaceKey(root) || !projectContains(root, request.workspace)) {
      throw new Error('headless 会话与本次工作区不匹配，不能复用其历史和记忆');
    }
    return { ...structuredClone(previous), projectRootPath: root, workspacePath: request.workspace };
  }
  return {
    id: `headless-${crypto.randomUUID()}`, title: request.prompt, model: request.model ?? '',
    workspacePath: request.workspace, projectRootPath: request.workspace, workspaceKind: 'project', time: '', status: 'done', badge: ['done', '待执行'],
    meta: '', chips: [], messages: [], files: [], turnCount: 0,
  };
}
