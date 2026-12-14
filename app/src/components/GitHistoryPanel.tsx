import { useEffect, useState } from 'react';
import { GitCommitHorizontal, RefreshCw } from 'lucide-react';
import { useAppState } from '../store/store';
import { activeWorkspacePath, gitIssuePresentation } from '../api/gitPresentation';
import { gitCommitListReport, type GitCommitListReport } from '../api/git';
import { ActionButton } from './ActionTooltip';

/** 右栏只读历史；文件变更与撤回在所属回复末尾处理。 */
export function GitHistoryPanel({ active }: { active: boolean }) {
  const state = useAppState(['sessionId', 'workspacePath', 'sessions', 'workspaceRevision']);
  const workspace = activeWorkspacePath(state);
  return <History key={workspace} workspace={workspace} active={active} revision={state.workspaceRevision} />;
}
function History({ workspace, active, revision }: { workspace: string; active: boolean; revision: number }) {
  const [report, setReport] = useState<GitCommitListReport>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [limit, setLimit] = useState(50);
  useEffect(() => {
    if (!active || !workspace) return;
    let cancelled = false;
    const load = async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoading(true); setError('');
      try { const value = await gitCommitListReport(workspace, workspace, limit); if (!cancelled) setReport(value); }
      catch (cause) { if (!cancelled) setError(gitIssuePresentation(cause instanceof Error ? cause.message : String(cause)).detail); }
      finally { if (!cancelled) setLoading(false); }
    };
    void load();
    return () => { cancelled = true; };
  }, [workspace, active, refresh, limit, revision]);
  return <section className="cg-git-history" aria-label="Git 历史"><header><strong>Git 历史</strong><span /><ActionButton aria-label="刷新 Git 历史" disabled={loading || !workspace} onClick={() => setRefresh(value => value+1)}><RefreshCw size={14} /></ActionButton></header>
    {!workspace && <p className="cg-panel-empty">选择项目后查看本地 Git 历史。</p>}{loading && <p className="muted" role="status">正在读取提交历史…</p>}
    {error && <p className="browser-error" role="alert">{error}</p>}
    {!loading && !error && workspace && !report?.commits.length && <p className="cg-panel-empty">暂无提交历史。</p>}
    {report?.commits.map(commit => <details className="cg-git-commit" key={commit.hash}><summary><GitCommitHorizontal size={14} /><span>{commit.subject}</span><code>{commit.shortHash}</code></summary>
      <p>{commit.author} · <time dateTime={commit.date}>{new Date(commit.date).toLocaleString()}</time></p><code>{commit.hash}</code>{commit.refs && <p>{commit.refs}</p>}</details>)}
    {report?.summary.has_more && <button className="btn" disabled={loading || limit >= 1000} onClick={() => setLimit(value => Math.min(1000, value+100))}>加载更多提交</button>}
  </section>;
}
