import { X } from 'lucide-react';
import { FileIcon } from './FileIcon';
import { ActionButton, ActionTooltip } from './ActionTooltip';
import './file-reference-chips.css';

/** 只投影显式路径，不因预览引用而读取文件或发送模型。 */
export function FileReferenceChips({ paths, onRemove }: { paths: readonly string[]; onRemove?: (index: number) => void }) {
  if (!paths.length) return null;
  return <div className="file-reference-chips" aria-label="文件引用">{paths.map((path, index) => <ActionTooltip key={path} label={path}>
    <span className="file-reference-chip" tabIndex={0}><FileIcon filename={path.replace(/:\d+$/, '')} size={14} /><span>{path.split(/[\\/]/).pop() || path}</span>
      {onRemove && <ActionButton aria-label={'移除文件引用 ' + path} onClick={() => onRemove(index)}><X size={12} /></ActionButton>}
    </span></ActionTooltip>)}</div>;
}
