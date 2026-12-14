import { FileText } from 'lucide-react';
import './reliability-status.css';

/** An explicit action restores text; discovering a draft never sends or overwrites it. */
export function DraftRecoveryNotice({ savedAt, disabled = false, restoreDisabled = false, onRestore, onDiscard }: {
  savedAt: number; disabled?: boolean; restoreDisabled?: boolean; onRestore: () => void; onDiscard: () => void;
}) {
  return <div className="draft-recovery-notice" role="status" aria-label="历史草稿恢复">
    <FileText size={13} aria-hidden="true" /><span>发现历史草稿</span>
    <time dateTime={new Date(savedAt).toISOString()}>{new Date(savedAt).toLocaleString('zh-CN')}</time>
    <button type="button" disabled={disabled || restoreDisabled} title={restoreDisabled ? '当前输入不为空，恢复不会覆盖它；请先处理当前输入。' : undefined} onClick={onRestore}>恢复</button>
    <button type="button" disabled={disabled} onClick={onDiscard}>清空</button>
  </div>;
}
