import type { Session } from '../data/types';
import { sessionWorkspaceKey } from './sessionWorkspace';

/** 只接受无歧义的规范路径；目录前缀必须有分隔符，不能把 project-2 当成 project 子目录。 */
export function projectContains(root: string, directory: string): boolean {
  if ([root, directory].some(path => path.replace(/\\/g, '/').split('/').some(part => part === '.' || part === '..'))) return false;
  const parent = sessionWorkspaceKey(root), child = sessionWorkspaceKey(directory);
  return Boolean(parent && child && (parent === child || child.startsWith(parent.replace(/\/$/, '') + '/')));
}

/** 旧会话只有在原续做根确实包含当前目录时才恢复稳定项目身份，不修改旧证据。 */
export function sessionProjectRoot(session: Pick<Session, 'workspacePath' | 'projectRootPath' | 'continuationState'>): string {
  const working = session.workspacePath || '';
  if (session.projectRootPath && projectContains(session.projectRootPath, working)) return session.projectRootPath;
  const previous = session.continuationState?.workspace;
  return previous && projectContains(previous, working) ? previous : working;
}

/** 用户选目录只改变同项目工作目录；跨项目由宿主创建新会话，禁止覆盖原任务。 */
export function selectSessionDirectory(session: Session, directory: string): {
  sameProject: boolean; patch: Pick<Session, 'workspacePath' | 'projectRootPath'>;
} {
  if (!sessionWorkspaceKey(directory)) throw new Error('工作目录无效，请重新选择本地目录');
  const root = sessionProjectRoot(session);
  const sameProject = projectContains(root, directory);
  return { sameProject, patch: { workspacePath: directory, projectRootPath: sameProject ? root : directory } };
}
