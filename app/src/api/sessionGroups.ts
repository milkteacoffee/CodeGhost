import type { Session } from '../data/types';

export const SHOW_ARCHIVED_CONVERSATIONS_EVENT = 'codeghost:show-archived-conversations';

export interface ProjectSessionGroup {
  key: string;
  path: string;
  name: string;
  sessions: Session[];
}

export function sessionWorkspaceGroupKey(path: string): string {
  const normalized = path.trim().replaceAll('\\', '/').replace(/\/+$/, '');
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith('//') ? normalized.toLocaleLowerCase() : normalized;
}

export function groupConversationSessions(sessions: Session[]): { ordinary: Session[]; projects: ProjectSessionGroup[] } {
  const ordinary: Session[] = [];
  const projects = new Map<string, ProjectSessionGroup>();
  for (const session of sessions) {
    const path = session.workspacePath?.trim();
    if (session.workspaceKind !== 'project' || !path) {
      ordinary.push(session);
      continue;
    }
    const key = sessionWorkspaceGroupKey(path);
    let group = projects.get(key);
    if (!group) {
      group = { key, path, name: path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path, sessions: [] };
      projects.set(key, group);
    }
    group.sessions.push(session);
  }
  return { ordinary, projects: [...projects.values()] };
}
