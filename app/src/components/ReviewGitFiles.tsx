import type { GitFileStatus } from '../api/git';
import { ReviewFileLabel } from './ReviewFileLabel';
import { Tooltip } from './Tooltip';
import { FileVerificationStatus } from './FileVerificationStatus';
import { useWorkspaceCodeVersion } from './useWorkspaceCodeVersion';
import type { VerificationRecord } from '../data/types';

/** Git状态未提供逐文件增删量时只展示状态，不发起逐文件请求或伪造计数。 */
export function ReviewGitFiles({ files, workspacePath, selectedPath, onSelect, verification }: {
  files: GitFileStatus[]; workspacePath?: string; selectedPath?: string; onSelect: (file: GitFileStatus) => void; verification?: VerificationRecord;
}) {
  const current = useWorkspaceCodeVersion(verification ? workspacePath : undefined);
  return files.map(file => <Tooltip key={file.path} label={file.path}
    description={file.unstaged ? '查看未暂存改动；部分暂存文件可切换差异范围。' : '查看已暂存差异，不会修改暂存内容。'} placement="left">
    <button className={`file-row review-file-row ${selectedPath === file.path ? 'active' : ''} ${file.unstaged ? 'pending' : 'staged'}`}
      onClick={() => onSelect(file)} aria-label={file.path} aria-pressed={selectedPath === file.path} aria-controls="file-review-window" type="button">
      <ReviewFileLabel path={file.path} workspacePath={workspacePath} status={file.staged && file.unstaged ? '部分暂存' : file.unstaged ? '待审' : '已暂存'} />
      <FileVerificationStatus path={file.path} verification={verification} current={current.version} />
      <span className="review-file-arrow" aria-hidden="true">›</span>
    </button>
  </Tooltip>);
}
