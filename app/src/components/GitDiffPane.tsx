import { Select } from './ui/Select';
import { GitDiffLines } from './GitDiffLines';
import { useMemo, useState } from 'react';
import type { GitDiffHunk, GitFileStatus } from '../api/git';
import { gitReviewDiffPreview } from '../api/gitReviewDiff';
import { isReviewMedia } from '../api/binaryReview';
import { BinaryReview } from './BinaryReview';
import { ReviewFileContent } from './ReviewFileContent';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import './git-review.css';

export function GitDiffPane({ file, workspacePath, revision, text, hunks, loading, error, warning, busy,
  hunkBusy, onAccept, onReject, onHunk, onRetry, staged = false, onScopeChange }: {
  file: GitFileStatus; workspacePath: string; revision: number; text: string; hunks: GitDiffHunk[];
  loading: boolean; error: string; warning: string; busy: boolean; hunkBusy: boolean;
  onAccept: () => void; onReject: () => void; onHunk: (hunk: GitDiffHunk, accept: boolean) => void; onRetry: () => void;
  staged?: boolean; onScopeChange?: (scope: 'unstaged' | 'staged') => void;
}) {
  const [view, setView] = useState<'diff' | 'file'>('diff');
  const preview = useMemo(() => gitReviewDiffPreview(text), [text]);
  return <section className="diff-pane" id="git-diff-preview" aria-label="所选 Git 文件差异">
    <div className="diff-head">
      <span className="diff-path" title={file.path}>{file.path}</span>
      <div className="flex-sp" />
      {staged ? <span className="pill">已暂存 · 只读</span> : <><Tooltip label="接受文件" description="把该文件尚未接受的改动加入 Git 暂存区，不会提交或推送。" placement="top">
        <button className="review-action accept" disabled={busy} onClick={onAccept}><I name="i-check" size={12} />接受</button>
      </Tooltip>
      <Tooltip label="拒绝文件" description="丢弃该文件未暂存改动；已经暂存的内容保留。未跟踪文件将删除，需要确认。" status="warning" placement="top">
        <button className="review-action reject" disabled={busy} onClick={onReject}><I name="i-x" size={12} />拒绝</button>
      </Tooltip></>}
    </div>
    <div className="review-file-tabs" aria-label="文件显示方式"><button type="button" aria-pressed={view === 'diff'} onClick={() => setView('diff')}>差异</button><button type="button" aria-pressed={view === 'file'} onClick={() => setView('file')}>当前文件</button>
      {file.staged && file.unstaged && onScopeChange && <Select aria-label="Git差异范围" value={staged ? 'staged' : 'unstaged'} onChange={event => { setView('diff'); onScopeChange(event.target.value === 'staged' ? 'staged' : 'unstaged'); }}>
        <option value="unstaged">未暂存</option><option value="staged">已暂存</option>
      </Select>}
    </div>
    {view === 'file' && (file.status === 'deleted' ? <div className="git-diff-notice" role="status">文件已删除，可在差异中查看删除内容。</div>
      : isReviewMedia(file.path) ? <BinaryReview path={file.path} workspacePath={workspacePath} status={file.status} revision={revision} />
        : <ReviewFileContent key={file.path} path={file.path} workspacePath={workspacePath} revision={revision} />)}
    {view === 'diff' && <>
    {!staged && hunks.length > 0 && <details className="git-hunk-controls"><summary>逐块审查 · {hunks.length}</summary>
      <div className="hunk-review-list" aria-label="未暂存变更块">
        {hunks.map(hunk => <div className="hunk-review-row" key={hunk.index}>
          <div className="hunk-review-text"><b>变更块 {hunk.index + 1}</b><code>{hunk.header}</code></div>
          <span className="hunk-delta">+{hunk.additions} / −{hunk.deletions}</span>
          <Tooltip label="接受变更块" description="仅将此块加入暂存区。" placement="left">
            <button className="icon-btn review-action accept" aria-label="接受变更块" disabled={hunkBusy} onClick={() => onHunk(hunk, true)}><I name="i-check" size={11} /></button>
          </Tooltip>
          <Tooltip label="拒绝变更块" description="确认后仅丢弃此块。" status="warning" placement="left">
            <button className="icon-btn review-action reject" aria-label="拒绝变更块" disabled={hunkBusy} onClick={() => onHunk(hunk, false)}><I name="i-x" size={11} /></button>
          </Tooltip>
        </div>)}
      </div>
    </details>}
    <div className="diff-code" role="region" aria-label={file.path + ' 的代码差异'} tabIndex={0} aria-busy={loading}>
      {loading ? <div className="git-diff-notice" role="status"><I name="i-refresh" className="spin" size={14} />正在读取差异…</div>
        : error ? <div className="git-diff-notice" role="alert"><span>{error}</span><button className="review-action" onClick={onRetry}>重试差异</button></div>
          : isReviewMedia(file.path) ? staged ? <div className="git-diff-notice">已暂存的二进制内容暂不预览，可切换查看当前文件。</div>
            : <BinaryReview key={workspacePath + ':' + file.path} path={file.path} workspacePath={workspacePath} status={file.status} revision={revision} />
            : text ? <GitDiffLines key={JSON.stringify([workspacePath,file.path,staged,revision])} path={file.path} staged={staged} lines={preview.lines} /> : <div className="git-diff-notice">没有可显示的文本差异；二进制、空文件或仅文件属性变更仍可按文件审查。</div>}
    </div>
    {!loading && warning && <div className="git-diff-notice warning" role="status">{warning}<button className="review-action" onClick={onRetry}>重试差异</button></div>}
    {!loading && !error && preview.omitted > 0 && <div className="git-diff-notice" role="status">共 {preview.total} 行，展示 {preview.lines.length} 行，省略 {preview.omitted} 行；文件操作仍作用于整个文件。</div>}
    </>}
  </section>;
}
