import { ActionButton } from '../components/ActionTooltip';
import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, FileCode2, X } from 'lucide-react';
import type { TaskChangesReport } from '../api/taskChanges';
import { workspaceRequest } from './Management';
import { request } from './protocol';
import { PanelState } from './PanelState';
import { BoundedSelect } from '../components/BoundedSelect';

export function Changes({ onClose, initialRunId }: { onClose: () => void; initialRunId?: string }) {
  const [checkpoints, setCheckpoints] = useState<Array<{ runId: string; label?: string; createdAt: string }>>([]);
  const [runId, setRunId] = useState('');
  const [report, setReport] = useState<TaskChangesReport>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true); setNotice('');
    try { await action(); } catch (error) { setNotice(error instanceof Error ? error.message : '操作未完成'); }
    finally { setBusy(false); }
  }, []);
  const load = useCallback(async () => { setCheckpoints((await workspaceRequest<{ checkpoints: typeof checkpoints }>({ action: 'changes' })).checkpoints); }, []);
  const compare = useCallback(async (id: string) => {
    setRunId(id); setReport((await workspaceRequest<{ report: TaskChangesReport }>({ action: 'changes', runId: id })).report);
  }, []);
  useEffect(() => { void run(async () => { await load(); if (initialRunId) await compare(initialRunId); }); }, [run, load, compare, initialRunId]);
  async function decide(decision: string, path?: string) {
    const targets = report?.reviewTargets?.filter(target => !path || path === target.path) ?? [];
    await workspaceRequest({ action: 'review', runId, decision, targets, all: !path });
    await compare(runId); await load();
  }
  return <section className="ide-history" aria-label="变更审查"><div className="settings-title"><h2>变更审查</h2><div className="compact-actions">
    <ActionButton aria-label="刷新改动" disabled={busy} onClick={() => void run(async () => { await load(); if (runId) await compare(runId); })}><RefreshCw size={14} /></ActionButton>
    <ActionButton aria-label="关闭改动" onClick={onClose}><X size={14} /></ActionButton></div></div>
    <BoundedSelect className="review-task-select" aria-label="选择修改任务" value={runId} disabled={busy} onChange={event => void run(() => compare(event.target.value))}>
      <option value="" disabled>选择修改任务</option>{checkpoints.map(item => <option key={item.runId} value={item.runId}>{item.label || item.runId}</option>)}</BoundedSelect>
    {notice && <PanelState kind="error" title="未能读取改动" description={notice} onRetry={() => void run(load)} />}
    {busy && <PanelState kind="loading" title="正在读取改动…" />}
    {!busy && !notice && !checkpoints.length && <PanelState title="暂无待审查改动" description="完成一次修改后，可在这里查看差异。" />}
    {report && <><p className="muted">{report.files.length} 个文件 · +{report.additions} −{report.deletions}{!report.countsExact ? '（部分统计）' : ''}</p>
      {report.files.map(file => <article className="ide-change-entry" key={file.path}>
        <div className="ide-data-row"><button disabled={busy || file.status === 'unavailable'} onClick={() => void run(async () => {
          await request('openDiff', { runId, path: file.path });
        })}><FileCode2 size={14} />{file.path}</button><small>+{file.additions ?? '?'} −{file.deletions ?? '?'}</small></div>
        <div className="compact-actions"><button disabled={busy} onClick={() => void run(async () => { await request('openFile', { path: file.path }); })}>打开</button>
          {report.reviewTargets?.some(target => target.path === file.path) && <><button disabled={busy} onClick={() => void run(() => decide('keep', file.path))}>保留</button>
            <button disabled={busy} onClick={() => void run(() => decide('restore', file.path))}>撤回</button></>}</div>
        {file.reason && <p className="muted">{file.reason}</p>}
      </article>)}
      {!!report.reviewTargets?.length && <div className="settings-footer"><button disabled={busy || report.truncated || report.recordedFiles !== report.reviewTargets.length} onClick={() => void run(() => decide('restore'))}>全部撤回</button>
        <button className="primary" disabled={busy || report.truncated || report.recordedFiles !== report.reviewTargets.length} onClick={() => void run(() => decide('keep'))}>全部保留</button></div>}
    </>}
  </section>;
}
