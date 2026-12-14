import * as HoverCard from '@radix-ui/react-hover-card';
import { useState } from 'react';
import { X } from 'lucide-react';
import { displayLocalPath } from '../api/localFileBrowser';
import type { DraftFileSnippet } from '../api/fileSnippetDraft';
import { FileIcon } from './FileIcon';
import './file-snippet-chips.css';

function displayPath(path: string, workspace: string) {
  const full = displayLocalPath(path).replaceAll('\\', '/');
  const root = displayLocalPath(workspace).replaceAll('\\', '/').replace(/\/$/, '');
  const windows = /^[a-z]:/i.test(full);
  const matches = root && (windows ? full.toLowerCase().startsWith(root.toLowerCase() + '/') : full.startsWith(root + '/'));
  return matches ? root.split('/').pop() + full.slice(root.length) : full.split('/').filter(Boolean).slice(-2).join('/');
}

function SnippetChip({ item, workspace, onRemove, disabled }: {
  item: DraftFileSnippet; workspace: string; onRemove: () => void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const reference = item.reference;
  const path = displayPath(reference.path, workspace);
  const range = reference.startLine ? `:${reference.startLine}-${reference.endLine ?? reference.startLine}` : '';
  const label = path + range;
  return <HoverCard.Root open={open} onOpenChange={setOpen} openDelay={180} closeDelay={160}>
    <span className="file-snippet-chip">
      <HoverCard.Trigger asChild><button type="button" className="file-snippet-trigger" aria-label={`预览代码引用 ${label}`}
        onClick={() => setOpen(value => !value)} onFocus={() => setOpen(true)} onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); }
        }}><FileIcon filename={reference.path} size={14} /><span>{label}</span>
        {reference.page && reference.page > 1 && <small>第{reference.page}页</small>}
      </button></HoverCard.Trigger>
      <button type="button" className="file-snippet-remove" aria-label={`移除代码引用 ${label}`} disabled={disabled}
        onClick={onRemove}><X size={12} /></button>
    </span>
    <HoverCard.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app')}>
      <HoverCard.Content className="file-snippet-preview" side="top" sideOffset={8} collisionPadding={12}
        role="region" aria-label={`代码引用预览 ${label}`}>
        <strong>{displayLocalPath(reference.path)}</strong>
        <small>{reference.side === 'before' ? '修改前文件' : reference.side === 'diff' ? '差异选区' : '当前文件'}
          {reference.page ? ` · 第 ${reference.page} 页` : ''}{reference.startLine ? ` · ${reference.page ? '本页' : ''}行 ${reference.startLine}–${reference.endLine ?? reference.startLine}` : ''}</small>
        <pre><code>{reference.text}</code></pre>
      </HoverCard.Content>
    </HoverCard.Portal>
  </HoverCard.Root>;
}

export function FileSnippetChips({ snippets, workspace, onRemove, disabled }: {
  snippets: readonly DraftFileSnippet[]; workspace: string; onRemove: (index: number) => void; disabled?: boolean;
}) {
  if (!snippets.length) { return null; }
  return <div className="file-snippet-chips" aria-label="代码片段引用">{snippets.map((item, index) =>
    <SnippetChip key={item.serialized + index} item={item} workspace={workspace} disabled={disabled} onRemove={() => onRemove(index)} />)}</div>;
}
