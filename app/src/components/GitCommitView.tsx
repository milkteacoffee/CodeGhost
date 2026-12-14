import type { GitCommitInfo, GitFileStatus } from '../api/git';
import { Tooltip } from './Tooltip';

function formatCommitDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function GitCommitView({ repoPath, stagedFiles, commitMessage, setCommitMessage, commitAction, commit,
  push, gitError, gitIssue, loadingCommits, commitsError, commitIssue, commits, repositoryReady }: {
  repoPath: string; stagedFiles: GitFileStatus[]; commitMessage: string; setCommitMessage: (value: string) => void;
  commitAction: 'commit' | 'push' | null; commit: () => Promise<void>; push: () => Promise<void>;
  gitError: string; gitIssue: { title: string; detail: string }; loadingCommits: boolean;
  commitsError: string; commitIssue: { title: string; detail: string }; commits: GitCommitInfo[]; repositoryReady: boolean;
}) {
  return (      <div className="commit-view">
        <div className="commit-controls">
          <input className="git-message" value={commitMessage} maxLength={240} onChange={event => setCommitMessage(event.target.value)} placeholder="提交说明（可选）" aria-label="Git 提交说明" />
          <div className="commit-action-row flex justify-end gap-2">
          <Tooltip label="提交已接受变更" description={stagedFiles.length ? `提交 ${stagedFiles.length} 个已接受并暂存的文件，不会包含待审核变更。` : '先在变更页接受需要提交的文件。'} status={stagedFiles.length ? 'ready' : 'disabled'} placement="top"><button className="review-action accept" disabled={!stagedFiles.length || commitAction !== null} onClick={() => void commit()}>{commitAction === 'commit' ? '提交中…' : '提交'}</button></Tooltip>
          <Tooltip label="推送到远端" description={gitError ? gitIssue.detail : '将当前分支已有的本地提交推送到配置的远端仓库。'} placement="top"><button className="review-action" disabled={!repoPath || !repositoryReady || !!gitError || commitAction !== null} onClick={() => void push()}>{commitAction === 'push' ? '推送中…' : '推送'}</button></Tooltip>
          </div>
        </div>
        <div className="commit-history" aria-label="Git 提交历史">
          {!repoPath && <div className="empty-review">当前会话尚未选择 Git 项目文件夹</div>}
          {repoPath && loadingCommits && <div className="empty-review">正在读取完整提交历史…</div>}
          {repoPath && !loadingCommits && (commitsError || gitError) && <div className="empty-review" role="status">{commitIssue.title}<br /><small>{commitIssue.detail}</small></div>}
          {repoPath && !loadingCommits && !commitsError && !gitError && commits.length === 0 && <div className="empty-review">暂无提交历史<br /><small>此处只显示当前项目文件夹真实的 Git 记录。</small></div>}
          {commits.map(commit => <div className="commit-row" key={commit.hash}>
            <span className="c-msg" title={commit.subject}>{commit.subject}</span>
            <span className="c-meta"><code title={commit.hash}>{commit.shortHash}</code><span className="c-author" title={commit.author}>{commit.author}</span><time dateTime={commit.date}>{formatCommitDate(commit.date)}</time></span>
            {commit.refs && <details className="commit-ref-details"><summary>分支与标签</summary><code className="commit-refs">{commit.refs}</code></details>}
          </div>)}
        </div>
      </div>);
}
