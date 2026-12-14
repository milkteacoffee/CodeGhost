// ══════════════════════════════════════════════════
// 右栏：真实 Git 变更审查与提交历史
// ══════════════════════════════════════════════════
import { ReviewTextSelect } from './ReviewTextSelect';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppDispatch, useAppState, useToast } from '../store/store';
import {
  gitAcceptHunk,
  gitCommit,
  gitDiscardUnstagedFile,
  gitListCommits,
  gitPush,
  gitRejectHunk,
  gitStageFile,
  gitStatus,
  type GitCommitInfo,
  type GitDiffHunk,
  type GitFileStatus,
  type GitStatus,
} from '../api/git';
import { Tooltip } from './Tooltip';
import { I } from './Icons';
import { ReviewGitFiles } from './ReviewGitFiles';
import { WORKSPACE_CHANGED } from '../api/workspace';
import { activeWorkspacePath, gitIssuePresentation } from '../api/gitPresentation';
import { createLatestRequestGate } from '../api/latestRequest';
import { createCoalescedTask } from '../api/coalescedTask';
import { RefactorRecovery } from './RefactorRecovery';
import { GitDiffPane } from './GitDiffPane';
import { GitCommitView } from './GitCommitView';
import { TaskChanges } from './TaskChanges';
import { ReviewFileWindow } from './ReviewFileWindow';
import { normalizeWorkspacePath } from '../api/runScheduler';
import { sessionWorkspaceKey } from '../api/sessionWorkspace';
import { loadGitReviewDiff } from '../api/gitReviewDiff';
import { ReviewVerification } from './ReviewVerification';

const POLL_INTERVAL = 20_000;
const REOPEN_REFRESH_INTERVAL_MS = 2_000;

export function Review({ active = true }: { active?: boolean }) {
  const state = useAppState(['sessionId', 'workspacePath', 'sessions']);
  // 工作区切换必须同步销毁旧审查状态；只在 effect 中清空会留下旧文件可操作的一帧。
  // 旧实例尚未返回的 Git 请求只能更新已卸载实例，不能覆盖新会话的审查结果。
  return <WorkspaceReview key={JSON.stringify([state.sessionId, activeWorkspacePath(state)])} active={active} />;
}

function WorkspaceReview({ active }: { active: boolean }) {
  const state = useAppState(['sessionId', 'workspacePath', 'sessions', 'reviewTab', 'workspaceRevision', 'focusPath']);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const repoPath = activeWorkspacePath(state);
  const session = state.sessions.work.find(item => item.id === state.sessionId);
  const workspaceKey = sessionWorkspaceKey(repoPath);
  const continuation = session?.continuationState;
  const reviewVerification = workspaceKey && (!continuation || sessionWorkspaceKey(continuation.workspace) === workspaceKey)
    ? continuation?.verification ?? session?.lastVerification : undefined;
  const messages = session?.messages || [];
  const checkpointRunId = messages.findLast(message => message.checkpointRunId
    && normalizeWorkspacePath(message.taskWorkspacePath || session?.workspacePath || '') === normalizeWorkspacePath(repoPath || ''))?.checkpointRunId;
  const [liveGit, setLiveGit] = useState<GitStatus | null>(null);
  const [gitError, setGitError] = useState('');
  const [commitsError, setCommitsError] = useState('');
  const gitIssue = gitIssuePresentation(gitError);
  const commitIssue = gitIssuePresentation(commitsError || gitError);
  const statusRequests = useRef(createLatestRequestGate());
  const commitRequests = useRef(createLatestRequestGate());
  const statusRefresh = useRef(createCoalescedTask());
  const commitRefresh = useRef(createCoalescedTask());
  useEffect(() => () => {
    statusRequests.current.invalidate();
    commitRequests.current.invalidate();
    statusRefresh.current.invalidate();
    commitRefresh.current.invalidate();
  }, []);
  const [liveDiff, setLiveDiff] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');
  const [diffWarning, setDiffWarning] = useState('');
  const [diffRevision, setDiffRevision] = useState(0);
  const [diffPath, setDiffPath] = useState('');
  const [hunks, setHunks] = useState<GitDiffHunk[]>([]);
  const [commits, setCommits] = useState<GitCommitInfo[]>([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [diffScope, setDiffScope] = useState<'unstaged' | 'staged'>('unstaged');
  const [refreshing, setRefreshing] = useState(false);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const [actingPath, setActingPath] = useState('');
  const [actingHunk, setActingHunk] = useState<number | null>(null);
  const [batchAction, setBatchAction] = useState<'accept' | 'reject' | null>(null);
  const [commitMessage, setCommitMessage] = useState('');
  const [commitAction, setCommitAction] = useState<'commit' | 'push' | null>(null);
  const [workspaceReadyRevision, setWorkspaceReadyRevision] = useState(0);
  const lastStatusRefresh = useRef({ revision: -1, readyRevision: -1, at: 0 });
  const lastCommitRefresh = useRef({ revision: -1, readyRevision: -1, at: 0 });
  const operationPending = useRef(false);

  const files = useMemo(() => (liveGit?.files || []).slice().sort((left, right) => {
    const reviewOrder = Number(right.unstaged) - Number(left.unstaged);
    return reviewOrder || left.path.localeCompare(right.path, 'zh-CN');
  }), [liveGit]);
  const pendingFiles = useMemo(() => files.filter(file => file.unstaged), [files]);
  const stagedFiles = useMemo(() => files.filter(file => file.staged), [files]);
  const activeFile = files.find(file => file.path === selectedPath);
  const stagedDiff = Boolean(activeFile?.staged && (!activeFile.unstaged || diffScope === 'staged'));
  const initialComparison = useRef(false);
  const previousComparison = useRef<'changes' | 'git'>(state.reviewTab === 'git' ? 'git' : 'changes');
  if (state.reviewTab !== 'commits') { previousComparison.current = state.reviewTab; }
  useEffect(() => {
    if (initialComparison.current || !active || state.reviewTab === 'commits' || (!liveGit && !gitError)) { return; }
    const comparison = checkpointRunId || !liveGit ? 'changes' : 'git';
    if (state.reviewTab !== comparison) { dispatch({ type: 'SET', payload: { reviewTab: comparison } }); }
  }, [active, checkpointRunId, liveGit, gitError, state.reviewTab, dispatch]);

  const refreshStatus = useCallback(() => statusRefresh.current.run(async () => {
    const isCurrent = statusRequests.current.begin();
    if (!repoPath) {
      setLiveGit(null);
      setGitError('');
      return;
    }
    setRefreshing(true);
    try {
      const status = await gitStatus(repoPath, repoPath);
      if (!isCurrent()) return;
      setLiveGit(status);
      setDiffRevision(value => value + 1);
      setGitError('');
      const sorted = status.files.slice().sort((left, right) => Number(right.unstaged) - Number(left.unstaged) || left.path.localeCompare(right.path, 'zh-CN'));
      setSelectedPath(current => {
        return sorted.find(file => file.path === current)?.path || '';
      });
    } catch (error) {
      if (!isCurrent()) return;
      setLiveGit(null);
      setGitError(error instanceof Error ? error.message : '无法读取 Git 状态');
    } finally {
      if (isCurrent()) setRefreshing(false);
    }
  }), [repoPath]);

  const refreshCommits = useCallback(() => commitRefresh.current.run(async () => {
    const isCurrent = commitRequests.current.begin();
    if (!repoPath) {
      setCommits([]);
      setCommitsError('');
      return;
    }
    setLoadingCommits(true);
    try {
      const nextCommits = await gitListCommits(repoPath, repoPath);
      if (!isCurrent()) return;
      setCommits(nextCommits);
      setCommitsError('');
    } catch (error) {
      if (!isCurrent()) return;
      setCommits([]);
      setCommitsError(error instanceof Error ? error.message : '无法读取 Git 提交历史');
    } finally {
      if (isCurrent()) setLoadingCommits(false);
    }
  }), [repoPath]);

  useEffect(() => {
    setSelectedPath('');
    setLiveDiff('');
    setHunks([]);
  }, [refreshStatus, workspaceReadyRevision]);

  useEffect(() => {
    const handleWorkspaceReady = () => setWorkspaceReadyRevision(value => value + 1);
    window.addEventListener(WORKSPACE_CHANGED, handleWorkspaceReady);
    return () => window.removeEventListener(WORKSPACE_CHANGED, handleWorkspaceReady);
  }, []);

  useEffect(() => {
    if (!repoPath || !active) return;
    const timer = window.setInterval(() => void refreshStatus(), POLL_INTERVAL);
    return () => window.clearInterval(timer);
  }, [repoPath, refreshStatus, active]);

  useEffect(() => {
    if (!active || !repoPath) { return; }
    const previous = lastStatusRefresh.current;
    const at = Date.now();
    if (previous.revision === state.workspaceRevision && previous.readyRevision === workspaceReadyRevision
      && at - previous.at < REOPEN_REFRESH_INTERVAL_MS) { return; }
    lastStatusRefresh.current = { revision: state.workspaceRevision, readyRevision: workspaceReadyRevision, at };
    void refreshStatus();
  }, [active, repoPath, state.workspaceRevision, workspaceReadyRevision, refreshStatus]);

  useEffect(() => {
    if (!active || state.reviewTab !== 'commits') { return; }
    const previous = lastCommitRefresh.current;
    const at = Date.now();
    if (previous.revision === state.workspaceRevision && previous.readyRevision === workspaceReadyRevision
      && at - previous.at < REOPEN_REFRESH_INTERVAL_MS) { return; }
    lastCommitRefresh.current = { revision: state.workspaceRevision, readyRevision: workspaceReadyRevision, at };
    void refreshCommits();
  }, [active, state.reviewTab, state.workspaceRevision, workspaceReadyRevision, refreshCommits]);

  useEffect(() => {
    setLiveDiff('');
    setHunks([]);
    setDiffPath('');
    setDiffError('');
    setDiffWarning('');
    if (!active || state.reviewTab !== 'git' || !repoPath || !activeFile) { setDiffLoading(false); return; }
    setDiffLoading(true);
    let cancelled = false;
    loadGitReviewDiff({ repoPath, filePath: activeFile.path, staged: stagedDiff }).then(result => {
      if (cancelled) return;
      setLiveDiff(result.text);
      setHunks(result.hunks);
      setDiffWarning(result.warning);
      setDiffPath(activeFile.path);
    }).catch(error => {
      if (!cancelled) setDiffError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (!cancelled) setDiffLoading(false);
    });
    return () => { cancelled = true; };
  }, [active, state.reviewTab, repoPath, activeFile?.path, stagedDiff, activeFile?.unstaged, diffRevision]);

  const refreshAll = async () => {
    await refreshStatus();
    if (state.reviewTab === 'commits') await refreshCommits();
  };

  const acceptFile = async (file: GitFileStatus) => {
    if (!repoPath || !file.unstaged || stagedDiff || operationPending.current) return;
    operationPending.current = true;
    setActingPath(file.path);
    try {
      await gitStageFile(repoPath, file.path, repoPath);
      toast(`已接受并暂存 ${file.path}`);
      dispatch({ type: 'BUMP_WORKSPACE', payload: { path: file.path } });
      await refreshStatus();
    } catch (error) {
      toast(`接受失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      operationPending.current = false;
      setActingPath('');
    }
  };

  const rejectFile = async (file: GitFileStatus) => {
    if (!repoPath || !file.unstaged || stagedDiff || operationPending.current) return;
    const action = file.status === 'untracked' ? '删除这个未跟踪文件' : '丢弃该文件尚未接受的项目文件夹改动';
    if (!window.confirm(`拒绝 ${file.path}？这会${action}。已经接受并暂存的内容不会受影响。`)) return;
    operationPending.current = true;
    setActingPath(file.path);
    try {
      await gitDiscardUnstagedFile(repoPath, file.path, repoPath);
      toast(`已拒绝 ${file.path} 的未接受改动`);
      dispatch({ type: 'BUMP_WORKSPACE', payload: { path: file.path } });
      await refreshStatus();
    } catch (error) {
      toast(`拒绝失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      operationPending.current = false;
      setActingPath('');
    }
  };

  const runBatch = async (action: 'accept' | 'reject') => {
    if (!repoPath || !pendingFiles.length || operationPending.current) return;
    if (action === 'reject' && !window.confirm(`拒绝全部 ${pendingFiles.length} 个未接受文件的项目文件夹改动？\n\n已接受并暂存的内容会保留。未跟踪文件会被删除。`)) return;
    operationPending.current = true;
    setBatchAction(action);
    const failed: string[] = [];
    try {
      for (const file of pendingFiles) {
        try {
          if (action === 'accept') await gitStageFile(repoPath, file.path, repoPath);
          else await gitDiscardUnstagedFile(repoPath, file.path, repoPath);
        } catch {
          failed.push(file.path);
        }
      }
      dispatch({ type: 'BUMP_WORKSPACE' });
      await refreshStatus();
      if (failed.length) toast(`${action === 'accept' ? '全部接受' : '全部拒绝'}完成，但 ${failed.length} 个文件未处理`);
      else toast(action === 'accept' ? `已接受并暂存全部 ${pendingFiles.length} 个文件` : `已拒绝全部 ${pendingFiles.length} 个未接受文件`);
    } finally {
      operationPending.current = false;
      setBatchAction(null);
    }
  };

  const actOnHunk = async (hunk: GitDiffHunk, accept: boolean) => {
    if (!repoPath || !activeFile?.unstaged || stagedDiff || operationPending.current || refreshing || diffLoading || diffPath !== activeFile.path || !hunk.fingerprint) return;
    if (!accept && !window.confirm(`拒绝 ${activeFile.path} 的第 ${hunk.index + 1} 个变更块？该块会从项目文件夹移除。`)) return;
    operationPending.current = true;
    setActingHunk(hunk.index);
    try {
      if (accept) await gitAcceptHunk(repoPath, activeFile.path, hunk.index, hunk.fingerprint, repoPath);
      else await gitRejectHunk(repoPath, activeFile.path, hunk.index, hunk.fingerprint, repoPath);
      toast(`${accept ? '已接受' : '已拒绝'}变更块 ${hunk.index + 1}`);
      dispatch({ type: 'BUMP_WORKSPACE', payload: { path: activeFile.path } });
      await refreshStatus();
    } catch (error) {
      toast(`${accept ? '接受' : '拒绝'}变更块失败：${error instanceof Error ? error.message : String(error)}`);
      await refreshStatus();
    } finally {
      operationPending.current = false;
      setActingHunk(null);
    }
  };

  const commit = async () => {
    if (!repoPath || !stagedFiles.length || commitAction) return;
    setCommitAction('commit');
    try {
      await gitCommit(repoPath, commitMessage.trim() || '维护：更新工作区内容', repoPath);
      setCommitMessage('');
      toast('已提交已接受的变更');
      dispatch({ type: 'BUMP_WORKSPACE' });
      await Promise.all([refreshStatus(), refreshCommits()]);
    } catch (error) {
      toast(`提交失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCommitAction(null);
    }
  };

  const push = async () => {
    if (!repoPath || commitAction) return;
    setCommitAction('push');
    try {
      await gitPush(repoPath, repoPath);
      toast('已推送到远端');
      await refreshCommits();
    } catch (error) {
      toast(`推送失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCommitAction(null);
    }
  };

  const isBusy = Boolean(actingPath || batchAction || actingHunk !== null || refreshing || commitAction);

  return (
    <aside className="review dark:bg-[#0c0c0d]!">
      <div className="review-head">
        <span className="review-title">变更审查</span>
        <div className="flex-sp" />
        {state.reviewTab !== 'changes' && <Tooltip label={`${files.length} 个改动文件，${pendingFiles.length} 个未暂存，${stagedFiles.length} 个已暂存`} description="部分暂存的文件只计一次。" placement="bottom">
          <span className="pill">文件 {files.length}</span>
        </Tooltip>}
        {state.reviewTab !== 'changes' && <Tooltip label="立即刷新" description="重新读取当前会话项目文件夹的 Git 状态、变更和提交历史。" placement="bottom">
          <button className="icon-btn" aria-label="立即刷新 Git 审查" onClick={() => void refreshAll()}>
            <I name="i-refresh" size={13} className={refreshing || loadingCommits ? 'spin' : undefined} />
          </button>
        </Tooltip>}
      </div>
      <ReviewVerification workspacePath={active ? repoPath : undefined} verification={reviewVerification} />
      <div className="review-tabs" role="tablist" aria-label="变更审查视图">
        <Tooltip label="文件变更" description="选择比较基准，点击文件在对话旁审查。" placement="bottom"><button className={`review-tab ${state.reviewTab !== 'commits' ? 'active' : ''}`} aria-selected={state.reviewTab !== 'commits'} role="tab" onClick={() => dispatch({ type: 'SET', payload: { reviewTab: previousComparison.current } })}>文件变更</button></Tooltip>
        <Tooltip label="提交历史" description="查看当前仓库所有本地分支的真实提交记录，并提交或推送已暂存内容。" placement="bottom"><button className={`review-tab ${state.reviewTab === 'commits' ? 'active' : ''}`} aria-selected={state.reviewTab === 'commits'} role="tab" onClick={() => dispatch({ type: 'SET', payload: { reviewTab: 'commits' } })}>提交历史</button></Tooltip>
      </div>
      <div className="hairline" />
      {state.reviewTab !== 'commits' && <div className="review-comparison flex-row! items-center! px-4! py-1!">
        <label className="shrink-0" htmlFor="review-comparison-base">比较基准</label>
        <ReviewTextSelect id="review-comparison-base" aria-label="文件比较基准" value={state.reviewTab} onChange={event => {
        initialComparison.current = true; setSelectedPath('');
        dispatch({ type: 'SET', payload: { reviewTab: event.target.value === 'git' ? 'git' : 'changes' } });
      }}><option value="changes">任务 · 修改前快照</option><option value="git">Git · 全部改动</option></ReviewTextSelect></div>}
      {state.reviewTab === 'changes' && <TaskChanges key={JSON.stringify([state.sessionId, repoPath])} workspacePath={repoPath || ''}
        verification={session?.lastVerification}
        checkpointRunId={checkpointRunId} revision={state.workspaceRevision + workspaceReadyRevision} focusPath={state.focusPath} running={session?.status === 'run'}
        docked previewActive={active} readOnly={Boolean(session?.archivedAt)} onReviewed={() => dispatch({ type: 'BUMP_WORKSPACE' })} />}
      {state.reviewTab !== 'changes' && <RefactorRecovery key={repoPath || ''} workspacePath={repoPath || ''} onChanged={refreshAll} />}

      {state.reviewTab === 'git' && <>
        <div className="review-batch-actions">
          <Tooltip label="全部接受" description="将所有待审核文件加入 Git 暂存区，后续可在提交历史页单独提交。" placement="bottom">
            <button className="review-action icon-btn accept" aria-label="全部接受" aria-busy={batchAction === 'accept'} disabled={!pendingFiles.length || isBusy} onClick={() => void runBatch('accept')}><I name="i-check" size={14} /></button>
          </Tooltip>
          <Tooltip label="全部拒绝" description="丢弃所有尚未接受的项目文件夹改动；已经接受并暂存的内容不会受影响。" status="warning" placement="bottom">
            <button className="review-action icon-btn reject" aria-label="全部拒绝" aria-busy={batchAction === 'reject'} disabled={!pendingFiles.length || isBusy} onClick={() => void runBatch('reject')}><I name="i-x" size={14} /></button>
          </Tooltip>
        </div>
        <div className="review-body">
          {!repoPath && <div className="empty-review">当前会话尚未选择项目文件夹<br /><small>选择一个 Git 项目文件夹后，可在这里审查真实变更。</small></div>}
          {repoPath && gitError && <div className="empty-review" role="status">{gitIssue.title}<br /><small>{gitIssue.detail}</small></div>}
          {repoPath && !gitError && pendingFiles.length === 0 && stagedFiles.length === 0 && <div className="empty-review">暂无待审变更<br /><small>当前项目文件夹没有尚未接受的文件。</small></div>}
          {stagedFiles.length > 0 && <Tooltip label="前往提交历史" description="提交已接受的文件，暂存差异仍可在下方查看。" placement="top"><button className="review-action accept" type="button" onClick={() => dispatch({ type: 'SET', payload: { reviewTab: 'commits' } })}>前往提交历史</button></Tooltip>}
          <ReviewGitFiles files={files} workspacePath={repoPath} selectedPath={activeFile?.path} verification={session?.lastVerification} onSelect={file => { setDiffScope(file.unstaged ? 'unstaged' : 'staged'); setSelectedPath(file.path); }} />
        </div>
        {active && activeFile && <ReviewFileWindow path={activeFile.path} baseline={stagedDiff ? 'Git · 已暂存' : 'Git · 未暂存'} onClose={() => setSelectedPath('')}>
          <GitDiffPane key={activeFile.path} file={activeFile} workspacePath={repoPath!} revision={diffRevision}
          staged={stagedDiff} onScopeChange={scope => setDiffScope(scope)}
          text={liveDiff} hunks={hunks} loading={diffLoading} error={diffError} warning={diffWarning}
          busy={isBusy} hunkBusy={isBusy || diffLoading || diffPath !== activeFile.path}
          onAccept={() => void acceptFile(activeFile)} onReject={() => void rejectFile(activeFile)}
          onHunk={(hunk, accept) => void actOnHunk(hunk, accept)} onRetry={() => setDiffRevision(value => value + 1)} />
        </ReviewFileWindow>}
      </>}

      {state.reviewTab === 'commits' && <GitCommitView repoPath={repoPath || ''} stagedFiles={stagedFiles}
        commitMessage={commitMessage} setCommitMessage={setCommitMessage} commitAction={commitAction}
        commit={commit} push={push} gitError={gitError} gitIssue={gitIssue} loadingCommits={loadingCommits}
        commitsError={commitsError} commitIssue={commitIssue} commits={commits} repositoryReady={Boolean(liveGit)} />}
    </aside>
  );
}
