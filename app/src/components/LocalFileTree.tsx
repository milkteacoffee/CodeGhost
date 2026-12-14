import { ChevronRight } from 'lucide-react';
import { FileIcon } from './FileIcon';
import { ActionTooltip } from './ActionTooltip';
import type { LocalDirectory, LocalFileEntry } from '../api/localFileBrowser';
import { displayLocalPath } from '../api/localFileBrowser';
import type { MouseEvent } from 'react';

/** 只递归已展开且已读取的目录；未展开分支不创建 DOM、不发起磁盘遍历。 */
export function LocalFileTree({ directory, cache, expanded, selected, root, disabled, onOpen, onMenu }: {
  directory: LocalDirectory; cache: Record<string, LocalDirectory>; expanded: Set<string>; selected: string;
  root: string; disabled: boolean; onOpen: (entry: LocalFileEntry) => void;
  onMenu: (event: MouseEvent, entry: LocalFileEntry) => void;
}) {
  return <ul role="group" className="cg-file-tree">{directory.entries.map(entry => {
    const open = expanded.has(entry.path);
    const fullPath = displayLocalPath(root.replace(/[\\/]+$/, '') + '/' + entry.path);
    return <li key={entry.path} role="treeitem" data-file-path={entry.path} aria-selected={selected === entry.path}
      aria-expanded={entry.directory ? open : undefined}>
      <div className={'cg-file-tree-row' + (selected === entry.path ? ' is-selected' : '')}
        onContextMenu={event => onMenu(event, entry)}>
        <ActionTooltip label={fullPath}><button type="button" className="cg-file-tree-open" disabled={disabled}
          aria-label={entry.name} aria-keyshortcuts="Shift+F10 ContextMenu"
          aria-description={'文件操作，引用路径 ' + entry.name} onClick={() => onOpen(entry)}
          onKeyDown={event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || disabled) return;
            if (!event.shiftKey || event.key !== 'F10') return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
          }}>
          <ChevronRight className={'cg-file-chevron' + (open ? ' is-open' : '')} size={12} style={{ visibility: entry.directory ? 'visible' : 'hidden' }} />
          <FileIcon filename={entry.name} isFolder={entry.directory} expanded={open} bytes={entry.bytes} /><span>{entry.name}</span>
        </button></ActionTooltip>
      </div>
      {entry.directory && open && cache[entry.path] && <LocalFileTree directory={cache[entry.path]} cache={cache} expanded={expanded}
        selected={selected} root={root} disabled={disabled} onOpen={onOpen} onMenu={onMenu} />}
      {entry.directory && open && cache[entry.path]?.omitted && <small className="muted">目录较大，仅显示部分文件</small>}
    </li>;
  })}{!directory.entries.length && <li role="none" className="muted">空</li>}</ul>;
}
