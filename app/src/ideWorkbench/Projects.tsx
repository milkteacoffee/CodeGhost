import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { projectOverview, type ProjectOverviewRow, type ProjectSessionMetadata } from '../api/projectOverview';
import { ProjectsSettings } from '../components/ProjectsSettings';
import { ActionButton } from '../components/ActionTooltip';
import { request } from './protocol';
import { PanelState } from './PanelState';
import { ideGitRemote } from './gitRemote';

interface ProjectPage { sessions: ProjectSessionMetadata[]; total: number; nextCursor: string | null }
const MAX_PROJECT_PAGES = 200;

/** 复用原生历史元数据分页；从不为了项目表格加载完整会话正文。 */
export function Projects({ recentPaths = [], workspacePath }: { recentPaths?: readonly string[]; workspacePath?: string }) {
  const [rows, setRows] = useState<ProjectOverviewRow[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lifecycle = useRef({ generation: 0 });
  const paths = useRef(recentPaths);
  useEffect(() => { paths.current = recentPaths; }, [recentPaths]);
  const load = useCallback(async () => {
    const scope = lifecycle.current;
    const token = ++scope.generation;
    setBusy(true); setError('');
    try {
      const sessions: ProjectSessionMetadata[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
        const result: ProjectPage = await request<ProjectPage>('inspect', { operation: 'workspace', payload: {
          action: 'sessionList', scope: 'all', kind: 'project', ...(cursor ? { cursor } : {}),
        } });
        if (token !== scope.generation) { return; }
        if (!Array.isArray(result.sessions) || !Number.isSafeInteger(result.total)) { throw new Error('需要更新本地核心才能查看全部项目。'); }
        sessions.push(...result.sessions); cursor = result.nextCursor;
        if (!cursor) { setRows(projectOverview(sessions, paths.current)); return; }
      }
      throw new Error('项目会话目录较大，尚未完整读取。请在 PC 端查看，已有数据已保留。');
    } catch (cause) { if (token === scope.generation) { setError(cause instanceof Error ? cause.message : '项目读取失败'); } }
    finally { if (token === scope.generation) { setBusy(false); } }
  }, []);
  useEffect(() => { const scope = lifecycle.current; let active = true;
    queueMicrotask(() => { if (active) { void load(); } });
    return () => { active = false; scope.generation++; }; }, [load]);
  return <>
    {busy && <PanelState kind="loading" title="正在读取项目目录…" description="仅加载共享的项目和会话元数据。" />}
    {error && <PanelState kind="error" title="项目目录读取失败" description={error} onRetry={() => void load()} />}
    {rows && <ProjectsSettings rows={rows} workspacePath={workspacePath} gitTransport={ideGitRemote} controls={<ActionButton aria-label="刷新项目" disabled={busy} onClick={() => void load()}><RefreshCw size={14} /></ActionButton>} />}
  </>;
}
