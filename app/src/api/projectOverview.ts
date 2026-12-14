import { sessionWorkspaceGroupKey } from './sessionGroups';

export interface ProjectSessionMetadata {
  id: string; workspaceKind?: string; workspacePath?: string; updatedAt?: string; startedAt?: string; archivedAt?: string;
}
export interface ProjectOverviewRow { key: string; name: string; path: string; sessions: number; updatedAt?: string; latestSessionId?: string; recent: boolean }
export type ProjectSort = 'activity' | 'name' | 'sessions';

/** 仅使用目录和会话元数据，不读取正文、不探测磁盘，也不把普通会话计入项目。 */
export function projectOverview(sessions: readonly ProjectSessionMetadata[], recentPaths: readonly string[] = []): ProjectOverviewRow[] {
  const rows = new Map<string, ProjectOverviewRow>();
  const ensure = (path: string, recent = false) => {
    const key = sessionWorkspaceGroupKey(path);
    let row = rows.get(key);
    if (!row) { row = { key, path, name: path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path, sessions: 0, recent }; rows.set(key, row); }
    if (recent) { row.recent = true; }
    return row;
  };
  for (const path of recentPaths) { if (path.trim()) { ensure(path.trim(), true); } }
  const seen = new Set<string>();
  for (const session of sessions) {
    if (session.workspaceKind !== 'project' || !session.workspacePath?.trim() || session.archivedAt || seen.has(session.id)) { continue; }
    seen.add(session.id);
    const row = ensure(session.workspacePath.trim());
    row.sessions++;
    const updatedAt = session.updatedAt || session.startedAt;
    if (!row.latestSessionId || updatedAt && Number.isFinite(Date.parse(updatedAt)) && (!row.updatedAt || Date.parse(updatedAt) > Date.parse(row.updatedAt))) {
      row.latestSessionId = session.id;
      row.updatedAt = updatedAt && Number.isFinite(Date.parse(updatedAt)) ? updatedAt : undefined;
    }
  }
  return [...rows.values()];
}

/** 项目搜索、筛选和排序在两种宿主内保持同一口径。 */
export function filterProjectOverview(rows: readonly ProjectOverviewRow[], query: string, filter: 'all' | 'sessions' | 'recent', sort: ProjectSort) {
  const needle = query.trim().toLocaleLowerCase();
  return rows.filter(row => `${row.name} ${row.path}`.toLocaleLowerCase().includes(needle)
    && (filter === 'all' || (filter === 'recent' ? row.recent : row.sessions > 0)))
    .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN') : (sort === 'sessions' ? b.sessions - a.sessions :
      (b.updatedAt ? Date.parse(b.updatedAt) : 0) - (a.updatedAt ? Date.parse(a.updatedAt) : 0)) || a.path.localeCompare(b.path));
}
