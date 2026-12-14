import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useAppDispatch, useAppState, useToast } from '../store/store';
import { gitCreateBranch, gitDeleteBranch, gitListBranches, gitSwitchBranch, type GitBranchInfo } from '../api/git';
import { gitIssuePresentation, isMissingGitRepository } from '../api/gitPresentation';
import { createLatestRequestGate } from '../api/latestRequest';
import { WORKSPACE_CHANGED } from '../api/workspace';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { useBoundedMenu } from './useBoundedMenu';
import { GitRemoteControls } from './GitRemoteControls';

/** 复用原分支管理与授权边界，入口与项目目录一起展示在输入栏。 */
export function WorkspaceBranchControl({ workspacePath: repoPath, disabled = false }: {
  workspacePath: string; disabled?: boolean;
}) {
  const state = useAppState(['workspaceRevision']);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branchLoading, setBranchLoading] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState('');
  const [deletingBranch, setDeletingBranch] = useState('');
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [branchCreateOpen, setBranchCreateOpen] = useState(false);
  const [branchQuery, setBranchQuery] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [branchError, setBranchError] = useState('');
  const [workspaceReadyRevision, setWorkspaceReadyRevision] = useState(0);
  const branchRequests = useRef(createLatestRequestGate());
  const scope = useRef({ path: repoPath });
  const mounted = useRef(true);
  if (scope.current.path !== repoPath) scope.current = { path: repoPath };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const branchRef = useRef<HTMLDivElement>(null);
  const branchMenuRef = useRef<HTMLDivElement>(null);
  useBoundedMenu(branchMenuRef, { anchorRef: branchRef, side: 'top', gap: 6, onDismiss: () => setBranchMenuOpen(false) });

  const currentBranch = branches.find(branch => branch.current && !branch.remote)?.name || '';
  const normalizedBranchQuery = branchQuery.trim().toLocaleLowerCase();
  const visibleBranches = branches.filter(branch => (
    !normalizedBranchQuery
    || branch.name.toLocaleLowerCase().includes(normalizedBranchQuery)
    || branch.upstream.toLocaleLowerCase().includes(normalizedBranchQuery)
  ));
  const localBranches = visibleBranches.filter(branch => !branch.remote);
  const remoteBranches = visibleBranches.filter(branch => branch.remote);
  const branchBusy = remoteBusy || branchLoading || creatingBranch || Boolean(switchingBranch) || Boolean(deletingBranch);

  const refreshBranches = async () => {
    const current = branchRequests.current.begin();
    const context = scope.current;
    const isCurrent = () => mounted.current && current() && scope.current === context;
    if (!repoPath) {
      setBranchLoading(false); setBranchError('');
      setBranches([]);
      return;
    }
    setBranchLoading(true);
    setBranchError('');
    try {
      const result = await gitListBranches(repoPath, repoPath);
      if (!isCurrent()) return;
      setBranches(result);
    } catch (error) {
      if (!isCurrent()) return;
      setBranches([]);
      setBranchError(error instanceof Error ? error.message : '读取分支失败');
    } finally {
      if (isCurrent()) setBranchLoading(false);
    }
  };

  useEffect(() => {
    setBranchMenuOpen(false);
    setSwitchingBranch(''); setDeletingBranch(''); setCreatingBranch(false);
    setBranchCreateOpen(false);
    setBranchQuery('');
    setNewBranchName('');
    setBranchError('');
    setBranches([]);
    void refreshBranches();
    return () => branchRequests.current.invalidate();
  }, [repoPath, state.workspaceRevision, workspaceReadyRevision]);

  useEffect(() => {
    const handleWorkspaceReady = () => setWorkspaceReadyRevision(value => value + 1);
    window.addEventListener(WORKSPACE_CHANGED, handleWorkspaceReady);
    return () => window.removeEventListener(WORKSPACE_CHANGED, handleWorkspaceReady);
  }, []);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (branchRef.current && !branchRef.current.contains(event.target as Node)) setBranchMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  useEffect(() => { if (disabled) setBranchMenuOpen(false); }, [disabled]);

  const switchBranch = async (branch: GitBranchInfo) => {
    if (!repoPath || branch.current || branchBusy || disabled) return;
    const context = scope.current;
    const isCurrent = () => mounted.current && scope.current === context;
    setSwitchingBranch(branch.name);
    setBranchError('');
    try {
      await gitSwitchBranch(repoPath, branch.name, branch.remote, repoPath);
      if (!isCurrent()) return;
      toast(branch.remote ? `已跟踪并切换到 ${branch.localName}` : `已切换到 ${branch.name}`);
      dispatch({ type: 'BUMP_WORKSPACE' });
      await refreshBranches();
      if (isCurrent()) setBranchMenuOpen(false);
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : '切换分支失败';
      setBranchError(message);
      toast(message);
    } finally {
      if (isCurrent()) setSwitchingBranch('');
    }
  };

  const createBranch = async (event: FormEvent) => {
    event.preventDefault();
    const branch = newBranchName.trim();
    if (!repoPath || !branch || branchBusy || disabled) return;
    const context = scope.current;
    const isCurrent = () => mounted.current && scope.current === context;
    setCreatingBranch(true);
    setBranchError('');
    try {
      await gitCreateBranch(repoPath, branch, repoPath);
      if (!isCurrent()) return;
      toast(`已新建并切换到 ${branch}`);
      setNewBranchName('');
      setBranchCreateOpen(false);
      dispatch({ type: 'BUMP_WORKSPACE' });
      await refreshBranches();
      if (isCurrent()) setBranchMenuOpen(false);
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : '新建分支失败';
      setBranchError(message);
      toast(message);
    } finally {
      if (isCurrent()) setCreatingBranch(false);
    }
  };

  const deleteBranch = async (branch: GitBranchInfo) => {
    if (!repoPath || branch.remote || branch.current || branchBusy || disabled) return;
    if (!window.confirm(`确定删除本地分支“${branch.name}”吗？\n\n仅已合并分支可以删除，未合并内容会被 Git 保留。`)) return;
    const context = scope.current;
    const isCurrent = () => mounted.current && scope.current === context;
    setDeletingBranch(branch.name);
    setBranchError('');
    try {
      await gitDeleteBranch(repoPath, branch.name, repoPath);
      if (!isCurrent()) return;
      toast(`已删除 ${branch.name}`);
      await refreshBranches();
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : '删除分支失败';
      setBranchError(message);
      toast(message);
    } finally {
      if (isCurrent()) setDeletingBranch('');
    }
  };

  return (
    <>
      {repoPath && (branches.length > 0 || Boolean(branchError && !isMissingGitRepository(branchError))) && <div className="branch-switcher" ref={branchRef}>
        <Tooltip label={currentBranch || '未连接 Git 分支'} description={disabled ? '当前会话正在运行，任务结束后才能管理分支。' : currentBranch ? '管理当前项目文件夹的本地与远程分支。' : '选择 Git 项目文件夹后可管理分支。'} status={currentBranch ? 'ready' : 'disabled'} placement="top">
          <button
            type="button"
            className="branch-trigger"
            aria-label="管理 Git 分支"
            aria-expanded={branchMenuOpen}
            disabled={!repoPath || disabled}
            onClick={() => {
              setBranchMenuOpen(open => !open);
              if (!branches.length) void refreshBranches();
            }}
          >
            <I name="i-branch" size={13} />
            <span title={currentBranch}>{currentBranch || '未连接分支'}</span>
            <I name="i-chev-d" size={10} />
          </button>
        </Tooltip>
        {branchMenuOpen && <div className="branch-menu" ref={branchMenuRef} role="menu" aria-label="Git 分支管理">
          <div className="branch-menu-head">
            <strong>Git 分支</strong>
            <Tooltip label="新建分支" description="从当前提交新建本地分支并立即切换。" placement="top">
              <button type="button" className="icon-btn" aria-label="新建分支" disabled={disabled || branchBusy} onClick={() => setBranchCreateOpen(open => !open)}><I name="i-plus" size={12} /></button>
            </Tooltip>
            <Tooltip label="刷新分支" description="重新读取本地与远程分支。" placement="top">
              <button type="button" className="icon-btn" aria-label="刷新分支" disabled={disabled || branchBusy} onClick={() => void refreshBranches()}><I name="i-refresh" size={12} className={branchLoading ? 'spin' : undefined} /></button>
            </Tooltip>
          </div>
          <GitRemoteControls workspacePath={repoPath} disabled={disabled || branchBusy} onBusyChanged={setRemoteBusy} onChanged={() => { dispatch({ type: 'BUMP_WORKSPACE' }); }} />
          {branchCreateOpen && <form className="branch-create" onSubmit={createBranch}>
            <input
              autoFocus
              value={newBranchName}
              onChange={event => setNewBranchName(event.target.value)}
              placeholder="feature/branch-name"
              aria-label="新分支名称"
              disabled={creatingBranch}
            />
            <Tooltip label="创建并切换" description="从当前提交创建这个本地分支，并立即切换到新分支。" placement="top">
              <button type="submit" className="branch-create-submit" disabled={!newBranchName.trim() || branchBusy}>创建</button>
            </Tooltip>
          </form>}
          <label className="branch-search">
            <I name="i-search" size={12} />
            <input value={branchQuery} onChange={event => setBranchQuery(event.target.value)} placeholder="搜索分支" aria-label="搜索 Git 分支" />
            {branchQuery && <Tooltip label="清除搜索" description="恢复显示全部本地与远程分支。" placement="top"><button type="button" aria-label="清除分支搜索" onClick={() => setBranchQuery('')}>×</button></Tooltip>}
          </label>
          {branchError && <details className="branch-error"><summary>{gitIssuePresentation(branchError).title}</summary><pre>{branchError}</pre></details>}
          <div className="branch-list">
            <div className="branch-group-label">本地 <span>{localBranches.length}</span></div>
            {localBranches.map(branch => <div className="branch-option-row" key={`local:${branch.name}`}>
              <Tooltip label={branch.current ? `${branch.name}（当前）` : `切换到 ${branch.name}`} description={branch.current ? '当前项目文件夹正在使用这个本地分支。' : '使用 Git switch 切换；冲突的未提交改动会由 Git 拒绝。'} placement="top">
                <button
                  type="button"
                  role="menuitem"
                  className={`branch-option ${branch.current ? 'current' : ''}`}
                  disabled={disabled || branch.current || branchBusy}
                  onClick={() => void switchBranch(branch)}
                  title={branch.name}
                >
                  <span>{branch.name}</span>
                  {branch.current ? <I name="i-check" size={12} /> : switchingBranch === branch.name ? <small>切换中…</small> : null}
                </button>
              </Tooltip>
              {!branch.current && <Tooltip label={`删除 ${branch.name}`} description="仅安全删除已经合并的本地分支。" placement="top">
                <button type="button" className="icon-btn branch-delete" aria-label={`删除分支 ${branch.name}`} disabled={disabled || branchBusy} onClick={() => void deleteBranch(branch)}><I name="i-x" size={11} /></button>
              </Tooltip>}
            </div>)}
            {!localBranches.length && <div className="branch-empty">没有匹配的本地分支</div>}
            <div className="branch-group-label">远程 <span>{remoteBranches.length}</span></div>
            {remoteBranches.map(branch => <Tooltip key={`remote:${branch.name}`} label={`跟踪 ${branch.name}`} description={`创建本地分支 ${branch.localName} 并跟踪这个远程分支。`} placement="top"><button
              type="button"
              role="menuitem"
              className="branch-option remote"
              disabled={disabled || branchBusy}
              onClick={() => void switchBranch(branch)}
              title={branch.name}
            >
              <span>{branch.name}</span>
              {switchingBranch === branch.name ? <small>跟踪中…</small> : null}
            </button></Tooltip>)}
            {!remoteBranches.length && <div className="branch-empty">没有匹配的远程分支</div>}
          </div>
        </div>}
      </div>}
    </>
  );
}
