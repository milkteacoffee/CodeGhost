import { ReviewTextSelect } from './ReviewTextSelect';
import { EmptyState } from './ui/EmptyState';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { listCheckpoints, type CheckpointSummary } from '../api/checkpoint';
import { formatCheckpointDate, getTaskChanges, type TaskChangesReport, type TaskFileChange } from '../api/taskChanges';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { ReviewFileLabel } from './ReviewFileLabel';
import { ReviewFileIcon } from './ReviewFileIcon';
import { FileVerificationStatus } from './FileVerificationStatus';
import { useWorkspaceCodeVersion } from './useWorkspaceCodeVersion';
import type { VerificationRecord } from '../data/types';
import { backgroundWork } from '../api/backgroundWork';
import { workspacesOverlap } from '../api/runScheduler';
import { canReviewEntireCheckpoint, reviewCheckpoint, stopCheckpointReviewWork, type CheckpointReviewAction, type CheckpointReviewTarget } from '../api/checkpointReview';
import { CheckpointRunNotice } from './CheckpointRunNotice';
import { ReviewFileWindow } from './ReviewFileWindow';
import { ResourceFilePreview } from './ResourceFilePreview';
import { PreviewExcerpt } from './PreviewExcerpt';
import { readTaskFilePage } from '../api/textFilePage';
import { FileDifference } from './TaskFileDifference';
import { fileIconColor } from './FileIcon';
import './task-changes.css';
import { CollapsibleDetails } from './CollapsibleDetails';
import * as HoverCard from '@radix-ui/react-hover-card';
import { ChatFileDialog } from './ChatFileDialog';
import { performArtifactFileAction } from '../api/artifactOpen';

const statusLabels: Record<TaskFileChange['status'], string> = { added: '新增', modified: '修改', deleted: '删除', unavailable: '未能比较' };

export function TaskChanges({ workspacePath, checkpointRunId, revision, focusPath, running = false, readOnly = false, docked = false, previewActive = true, onReviewed, verification,
  inline = false, compact = false, panel = false, loadReport = getTaskChanges, reviewChanges = reviewCheckpoint, loadPage = readTaskFilePage, loadDifference, onOpenFile }: {
  workspacePath: string; checkpointRunId?: string; revision: number; focusPath?: string; running?: boolean; readOnly?: boolean; docked?: boolean; previewActive?: boolean; onReviewed?: () => void; verification?:VerificationRecord;
  inline?: boolean; compact?: boolean; panel?: boolean; loadReport?: typeof getTaskChanges; reviewChanges?: typeof reviewCheckpoint;
  loadPage?: typeof readTaskFilePage; loadDifference?: (path: string) => Promise<TaskFileChange>;
  onOpenFile?: (path: string) => Promise<unknown>;
}) {
  const currentVersion=useWorkspaceCodeVersion(verification?workspacePath:undefined);
  const [selectedFile, setSelectedFile] = useState('');
  const [fileView, setFileView] = useState<'diff' | 'file' | 'before'>('diff');
  const [history, setHistory] = useState<CheckpointSummary[]>([]);
  const [selected, setSelected] = useState(checkpointRunId || '');
  const [report, setReport] = useState<TaskChangesReport | null>(null);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [loading, setLoading] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [localRevision, setLocalRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [confirmation, setConfirmation] = useState<{ action: CheckpointReviewAction; targets: CheckpointReviewTarget[]; all: boolean } | null>(null);
  const operation = useRef(false);
  const view = useRef({ workspacePath, selected });
  view.current = { workspacePath, selected };
  const background = useSyncExternalStore(backgroundWork.subscribe, backgroundWork.getSnapshot);
  const work = background.work.filter(item => workspacesOverlap(item.workspacePath, workspacePath));
  const blocked = running || work.length > 0;
  const stopping = work.some(item => item.stopping);
  const requests = useRef(0);
  useEffect(() => { setSelectedFile(''); setConfirmation(null); setNotice(''); }, [workspacePath, selected]);
  useEffect(() => { setFileView('diff'); }, [selectedFile]);
  useEffect(() => { setSelected(checkpointRunId || ''); }, [checkpointRunId]);
  useEffect(() => {
    let cancelled = false;
    if (!workspacePath || inline || panel) { setHistory([]); return; }
    void listCheckpoints(workspacePath).then(records => {
      if (!cancelled) { setHistory(records); setHistoryError(''); }
    }).catch(() => { if (!cancelled) { setHistory([]); setHistoryError('无法读取项目的修改前快照。'); } });
    return () => { cancelled = true; };
  }, [workspacePath, revision, localRevision, checkpointRunId, inline, panel]);
  const refresh = useCallback(async () => {
    const token = ++requests.current;
    setReport(null); setError('');
    if (!workspacePath || !selected) { setLoading(false); return; }
    setLoading(true);
    try {
      const result = await loadReport(workspacePath, selected);
      if (compact && result.runId !== selected && result.baselineStatus !== 'missing') throw new Error('任务快照不匹配');
      if (requests.current === token) setReport(result);
    } catch {
      if (requests.current === token) setError('无法比较已记录文件。快照可能已清理，或文件当前无法读取。');
    } finally { if (requests.current === token) setLoading(false); }
  }, [workspacePath, selected, loadReport, compact]);
  useEffect(() => { void refresh(); return () => { requests.current++; }; }, [refresh, revision, localRevision, blocked]);
  const performReview = async () => {
    if (!confirmation || operation.current || blocked || readOnly) return;
    const current = { workspacePath, selected };
    operation.current = true; setReviewing(true); setError('');
    try {
      const result = await reviewChanges(workspacePath, selected, confirmation.action, confirmation.targets, confirmation.all);
      onReviewed?.();
      if (view.current.workspacePath === current.workspacePath && view.current.selected === current.selected) {
        setConfirmation(null);
        setNotice(`${result.action === 'keep' ? '已保留' : '已撤销'} ${result.paths.length} 个记录文件${result.cleanupWarnings.length ? '；部分旧备份清理未完成，请检查目录权限。' : '。'}`);
        setLocalRevision(value => value + 1);
      }
    } catch (cause) {
      if (view.current.workspacePath === current.workspacePath && view.current.selected === current.selected) {
        setConfirmation(null); setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally { operation.current = false; setReviewing(false); }
  };
  const requestReview = (action: CheckpointReviewAction, targets: CheckpointReviewTarget[], all = false) => {
    if (blocked || readOnly || loading || operation.current || !targets.length) return;
    setConfirmation({ action, targets, all }); setError(''); setNotice('');
  };
  const candidates = history.some(item => item.runId === checkpointRunId) || !checkpointRunId ? history
    : [{ runId: checkpointRunId, label: '当前任务', createdAt: '', fileCount: 0, totalBytes: 0 }, ...history];
  const activeFile = report?.files.find(file => file.path === selectedFile);
  // 自动聚焦仅标记当前报告已有的行；预览仍须用户点击，且不覆盖手动选择。
  const focusedFile = report?.files.find(file => file.path === focusPath);
  const highlightedPath = activeFile?.path || focusedFile?.path;
  const confirmationView = confirmation && <div className="task-review-confirm" role="dialog" aria-label={confirmation.action === 'keep' ? '确认保留改动' : '确认撤销改动'} onKeyDown={event => { if (event.key === 'Escape' && !reviewing) setConfirmation(null); }}>
      <strong>{confirmation.action === 'keep' ? '保留当前文件内容？' : '恢复这些文件到首次修改前？'}</strong>
      <p>{confirmation.action === 'keep' ? '保留后清除所选文件的本次回滚记录，不会暂存、提交或推送 Git。' : '本次新增的文件会删除；仅处理下列记录文件，不撤销命令等其他副作用。若内容已变化会拒绝覆盖。'}</p>
      <ul>{confirmation.targets.map(target => <li key={target.path}>{target.path}</li>)}</ul>
      <div className="task-review-actions"><button type="button" className="btn ghost" disabled={reviewing} onClick={() => setConfirmation(null)}>取消</button><button type="button" className="btn" disabled={reviewing || blocked || readOnly} onClick={() => void performReview()}>{reviewing ? '处理中…' : confirmation.action === 'keep' ? '确认保留' : '确认撤销'}</button></div>
    </div>;
  const fileActions = (file: TaskFileChange) => file.status !== 'unavailable' && <div className="task-review-actions task-change-file-actions">
            {(['keep', 'restore'] as const).map(action => {
              const target = report?.reviewTargets?.find(item => item.path === file.path);
              return <Tooltip key={action} label={action === 'keep' ? '保留此文件' : '撤销此文件'}><button key={action} type="button" aria-label={action === 'keep' ? '保留此文件' : '撤销此文件'} className={`review-action icon-btn ${action === 'keep' ? 'accept' : 'reject'}`} disabled={blocked || readOnly || reviewing || loading || file.truncated || !target} onClick={() => target && requestReview(action, [target])}><I name={action === 'keep' ? 'i-check' : 'i-undo'} size={14} /></button></Tooltip>;
            })}
          </div>;
  const FileWindow = inline ? ChatFileDialog : ReviewFileWindow;
  const batchActions = report && report.baselineStatus === 'available' && report.recordedFiles > 0 && <div className="task-review-actions" aria-label="本次任务改动操作">
    <Tooltip label="保留改动" description={canReviewEntireCheckpoint(report) ? '确认保留这些文件。' : '部分文件暂时无法检查。'}><button type="button" className="review-action accept" aria-label={panel ? '接受全部更改' : '全部保留'} disabled={blocked || readOnly || reviewing || loading || !canReviewEntireCheckpoint(report)} onClick={() => requestReview('keep', report.reviewTargets || [], true)}><I name="i-check" size={14} />{panel ? '接受全部更改' : '保留改动'}</button></Tooltip>
    <Tooltip label="撤销改动" description={canReviewEntireCheckpoint(report) ? '恢复修改前的文件，操作前确认范围。' : '部分文件暂时无法检查。'}><button type="button" className="review-action reject" aria-label={panel ? '撤销全部更改' : '全部撤销'} disabled={blocked || readOnly || reviewing || loading || !canReviewEntireCheckpoint(report)} onClick={() => requestReview('restore', report.reviewTargets || [], true)}><I name="i-undo" size={14} />{panel ? '撤销全部更改' : '撤销改动'}</button></Tooltip>
  </div>;
  return <section className={'task-changes' + (inline ? ' cg-result-changes' : '')} data-checkpoint-run={checkpointRunId} aria-label="任务文件变更">
    <div className="task-changes-toolbar">
      {compact ? <div className="turn-changes-head">
        <strong>变更与审查</strong>
        {report?.baselineStatus === 'available' && <span>{report.files.length} 个文件</span>}
        {report?.countsExact && report.files.length > 0 && <small className="cg-result-file-delta">
          <b>+{report.additions}</b> <em>−{report.deletions}</em></small>}
      </div> : inline || panel ? <strong>{panel ? '当前任务变更' : '本轮文件变更'}</strong> : <><label htmlFor="task-change-snapshot">比较任务</label>
      <ReviewTextSelect id="task-change-snapshot" value={selected} disabled={reviewing} onChange={event => setSelected(event.target.value)}>
        <option value="">选择任务</option>
        {candidates.map(item => {
          const date = item.createdAt ? formatCheckpointDate(item.createdAt) : '';
          return <option key={item.runId} value={item.runId}>{item.runId === checkpointRunId ? '当前对话 · ' : '项目记录 · '}{item.label || '文件改动'}{date ? ` · ${date}` : ''}</option>;
        })}
      </ReviewTextSelect></>}
      <Tooltip label="刷新任务文件差异" description="重新读取所选快照并比较当前项目文件。">
        <button type="button" className="icon-btn" aria-label="刷新任务文件差异" disabled={loading || reviewing || !selected} onClick={() => void refresh()}><I name="i-refresh" size={13} className={loading ? 'spin' : undefined} /></button>
      </Tooltip>
      <Tooltip label="比较范围说明" description={<>比较任务快照与当前文件，无需 Git。缺少快照时无法还原当时的改动。{report?.limitation && <><br />{report.limitation}</>}</>} placement="left">
        <button type="button" className="icon-btn" aria-label="比较范围说明"><I name="i-info" size={14} /></button>
      </Tooltip>
    </div>
    {running && <p className="task-change-note" role="status">任务执行中，文件仍可能变化。</p>}
    {blocked && <CheckpointRunNotice stopping={stopping} onStop={work.length ? () => stopCheckpointReviewWork(workspacePath) : undefined} />}
    {readOnly && <p className="task-change-note" role="status">此会话已归档，仅查看差异；恢复会话后可确认改动。</p>}
    {notice && <p className="task-review-success" role="status">{notice}</p>}
    {!workspacePath && <div className="empty-review">选择项目文件夹后，在这里查看文件变化。</div>}
    {workspacePath && !selected && <EmptyState title="暂无关联的任务快照" detail="任务修改文件后，会在这里显示可审查的变更。" />}
    {historyError && <p className="task-change-note" role="status">{historyError}</p>}
    {loading && <p className="task-change-note" role="status">正在比较文件…</p>}
    {error && <p className="task-change-note" role="alert">{error}</p>}
    {(!docked || !activeFile) && confirmationView}
    {report && <>
      {!panel && !compact && batchActions}
      {(!compact || report.baselineStatus === 'missing') && <p className="task-change-note" role="status">{report.baselineStatus === 'missing' ? '暂时无法读取改动记录' : `${report.files.length} 个文件变化${report.countsExact ? ` · +${report.additions} / −${report.deletions}` : ' · 部分文件待检查'}`}</p>}
      {report.recordedFiles > 0 && !canReviewEntireCheckpoint(report) && <CollapsibleDetails className="task-comparison-details" collapseLabel="收起原因"
        summary="部分文件暂时无法检查">
        <p className="task-change-note">已检查 {report.comparedFiles}/{report.recordedFiles} 个文件。为保护现有文件，批量操作暂不可用。</p>
        <p className="task-change-note">{report.reason || '差异可能达到比较预算，或原始记录缺失。点击文件可切换分页正文；未完整比较前不执行批量操作。'}</p>
        <button type="button" className="review-action" disabled={loading || reviewing} onClick={() => void refresh()}>重新检查</button>
      </CollapsibleDetails>}
      {report.baselineStatus === 'available' && report.files.length === 0 && <div className="empty-review">{report.recordedFiles === 0 ? report.reason || '本次任务的已记录改动已完成审查。' : report.truncated ? '已比较的文件没有变化，仍有记录未完成比较。' : '已记录文件与修改前一致。'}<br /><small>这项比较只覆盖已记录的路径。</small></div>}
      <div className="task-change-files">
        {docked ? report.files.map(file => <HoverCard.Root openDelay={200} closeDelay={120} key={file.path}><div className="task-change-file">
          <HoverCard.Trigger asChild><button type="button" className="task-change-open" aria-label={file.path} aria-pressed={highlightedPath === file.path} onClick={() => { setSelectedFile(file.path); setConfirmation(null); }}>
            {inline ? <><ReviewFileIcon path={file.path} /><span className="cg-result-file-path" title={file.path} style={{ color: fileIconColor(file.path) }}>{file.path}</span><small className="cg-result-file-delta"><b>+{file.additions ?? '?'}</b> <em>−{file.deletions ?? '?'}</em></small></>
              : <ReviewFileLabel path={file.path} workspacePath={workspacePath} status={statusLabels[file.status]} additions={file.additions} deletions={file.deletions} />}
            {verification && <FileVerificationStatus path={file.path} verification={verification} current={currentVersion.version} />}<I name="i-chev-r" size={12} />
          </button></HoverCard.Trigger>
        </div>{!activeFile && <HoverCard.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app')}>
          <HoverCard.Content className="cg-change-hover" side="top" collisionPadding={12}>
            <strong>{file.path}</strong>
            {compact && file.status === 'unavailable'
              ? <PreviewExcerpt load={request => loadPage(workspacePath, { ...request, runId: selected, path: file.path, side: 'current' })} />
              : <FileDifference file={file} loadFile={loadDifference} />}
          </HoverCard.Content>
        </HoverCard.Portal>}</HoverCard.Root>) : report.files.map(file => <details className="task-change-file" key={file.path} open={report.files.length === 1 ? true : undefined}>
          <summary><ReviewFileLabel path={file.path} workspacePath={workspacePath} status={statusLabels[file.status]} additions={file.additions} deletions={file.deletions} /></summary>
          <FileDifference file={file} loadFile={loadDifference} />
          {fileActions(file)}
        </details>)}
      </div>
      {(panel || compact) && batchActions}
      {docked && previewActive && activeFile && <FileWindow path={activeFile.path} sourceRoot={workspacePath} baseline="任务 · 修改前"
        onOpenFile={() => onOpenFile ? onOpenFile(activeFile.path) : performArtifactFileAction({
          id: activeFile.path, kind: 'change', status: 'ok', title: activeFile.path, path: activeFile.path,
        }, workspacePath, 'openWith')}
        navigation={{ items: report?.files.map(file => ({ path: file.path })) || [], busy: loading || reviewing,
          onSelect: path => { if (report?.files.some(file => file.path === path)) { setSelectedFile(path); setConfirmation(null); } } }}
        onClose={() => { setSelectedFile(''); setConfirmation(null); }}>
        <section className="diff-pane" aria-label="所选任务文件差异" data-preview-side={fileView === 'before' ? 'before' : fileView === 'diff' ? 'diff' : 'current'}>
          <div className="diff-head"><span className="diff-path" title={activeFile.path}>{activeFile.path}</span>{fileActions(activeFile)}</div>
          <div className="review-file-tabs" aria-label="文件显示方式"><button type="button" aria-pressed={fileView === 'diff'} onClick={() => setFileView('diff')}>差异</button><button type="button" aria-pressed={fileView === 'file'} onClick={() => setFileView('file')}>当前文件</button><button type="button" aria-pressed={fileView === 'before'} onClick={() => setFileView('before')}>修改前文件</button></div>
          {confirmationView}
          {notice && <p className="task-review-success" role="status">{notice}</p>}
          {error && <p className="task-change-note" role="alert">{error}</p>}
          {fileView === 'diff' ? <FileDifference key={selected + ':' + activeFile.path} file={activeFile} loadFile={loadDifference} />
            : <ResourceFilePreview path={activeFile.path} key={selected + ':' + activeFile.path + ':' + fileView + ':' + revision}
              loadPage={request => loadPage(workspacePath, { ...request, runId: selected, path: activeFile.path, side: fileView === 'before' ? 'before' : 'current' })} />}
        </section>
      </FileWindow>}
    </>}
  </section>;
}
