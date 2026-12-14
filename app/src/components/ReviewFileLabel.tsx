import { ReviewFileIcon } from './ReviewFileIcon';
import './review-file-label.css';

/** 文件名独占一行，目录单行省略，状态和真实增删量另行显示；悬停可读绝对路径。 */
export function ReviewFileLabel({ path, workspacePath, status, additions, deletions }: {
  path: string; workspacePath?: string; status: string; additions?: number | null; deletions?: number | null;
}) {
  const segments = path.split(/[\\/]/);
  const name = segments.pop() || path;
  const directory = segments.join('/') || '项目根目录';
  const fullPath = workspacePath && !/^(?:[a-z]:[\\/]|[\\/])/i.test(path)
    ? `${workspacePath.replace(/[\\/]+$/, '')}/${path}`.replaceAll('\\', '/') : path;
  return <span className="review-file-label flex min-w-0 flex-1 flex-col gap-1">
    <span className="review-file-label-main flex min-w-0 items-center gap-2">
      <ReviewFileIcon path={path} /><span className="review-file-basename truncate" title={fullPath}>{name}</span>
    </span>
    <span className="review-file-directory" title={fullPath}>{directory}</span>
    <span className="review-file-summary">
      <span className="review-file-state">{status}</span>
      {additions !== undefined && <span className="review-file-delta added">+{additions ?? '?'}</span>}
      {deletions !== undefined && <span className="review-file-delta deleted">−{deletions ?? '?'}</span>}
    </span>
  </span>;
}
