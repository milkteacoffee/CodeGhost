import { workspacePathKey } from './workspacePreferences';

export interface SessionProjectOption { path: string; name: string }

export function sessionProjectOptions(sessions: readonly { workspaceKind?: string; workspacePath?: string }[], recent: readonly string[]): SessionProjectOption[] {
  const projects = new Map<string, SessionProjectOption>();
  const paths = [...sessions.filter(session => session.workspaceKind === 'project').map(session => session.workspacePath || ''), ...recent];
  for (const path of paths) {
    const key = workspacePathKey(path);
    if (!key || projects.has(key)) continue;
    projects.set(key, { path, name: path.split(/[\/]/).filter(Boolean).at(-1) || path });
  }
  return [...projects.values()];
}
