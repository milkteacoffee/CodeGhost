import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, FolderTree, X } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import { FileIcon } from './FileIcon';
import { closePreviewTab, closePreviewTabs, openPreviewTab, type PreviewTabCloseScope } from '../api/filePreviewTabs';
import { ContextMenu, type ContextMenuPosition } from './ContextMenu';
import './chat-file-dialog.css';

export interface PreviewNavigation {
  items: readonly { path: string; label?: string }[];
  opened?: readonly string[];
  onSelect?: (path: string) => void;
  onCloseTab?: (path: string) => void;
  onCloseTabs?: (paths: readonly string[], active: string) => void;
  tree?: ReactNode;
  externalTree?: boolean;
  busy?: boolean;
  error?: string;
}

/** 导航只使用调用方已有的文件和授权；不从路径推导新的读取权限。 */
export function FilePreviewNavigation({ path, navigation, toolbar, onClose, children }: {
  path: string; navigation?: PreviewNavigation; toolbar?: ReactNode; onClose?: () => void; children: ReactNode;
}) {
  const [treeOpen, setTreeOpen] = useState(true);
  const [visited, setVisited] = useState<string[]>([path]);
  const [tabMenu, setTabMenu] = useState<(ContextMenuPosition & { path: string }) | null>(null);
  const active = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  if (!visited.includes(path)) { setVisited(openPreviewTab(visited, path)); }
  useEffect(() => { active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [path]);
  if (!navigation) { return <div className="cg-file-dialog-body">{children}</div>; }
  const { items, onSelect, busy, error } = navigation;
  const index = items.findIndex(item => item.path === path);
  const tabs = navigation.opened ?? openPreviewTab(visited, path)
    .filter(value => value === path || items.some(item => item.path === value));
  const select = (value: string) => {
    if (!busy && value !== path && items.some(item => item.path === value)) { onSelect?.(value); }
  };
  const close = (value: string) => {
    if (busy) { return; }
    if (navigation.onCloseTab) { navigation.onCloseTab(value); return; }
    const next = closePreviewTab(tabs, path, value);
    setVisited(next.paths);
    if (!next.active) { onClose?.(); } else { select(next.active); }
  };
  const closeGroup = (scope: PreviewTabCloseScope) => {
    if (!tabMenu || busy) { return; }
    const next = closePreviewTabs(tabs, path, tabMenu.path, scope);
    setTabMenu(null);
    if (!next.closed.length) { return; }
    if (navigation.onCloseTabs) {
      navigation.onCloseTabs(next.closed, next.active);
      return;
    }
    if (navigation.onCloseTab) { next.closed.forEach(navigation.onCloseTab); }
    setVisited(next.paths);
    if (!next.active) { onClose?.(); } else if (next.active !== path) { select(next.active); }
  };
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, value: string) => {
    const current = tabs.indexOf(value);
    if (event.key === 'Delete') { event.preventDefault(); close(value); return; }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { return; }
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    select(tabs[next]);
    requestAnimationFrame(() => active.current?.focus({ preventScroll: true }));
  };
  return <div className="cg-preview-browser" data-tree-open={treeOpen && !navigation.externalTree} aria-busy={busy}>
    {treeOpen && !navigation.externalTree && <aside className="cg-preview-file-list" aria-label="预览文件列表">
      {navigation.tree || <nav>{items.map(item => <button type="button" key={item.path} title={item.path}
        aria-current={item.path === path ? 'page' : undefined} disabled={busy} onClick={() => select(item.path)}>
        <FileIcon filename={item.path} size={14} /><span>{item.label || item.path}</span>
      </button>)}</nav>}
    </aside>}
    <div className="cg-preview-editor">
      <div className="cg-preview-tabs-bar">
        {!navigation.externalTree && <ActionButton aria-label={treeOpen ? '收起预览文件列表' : '展开预览文件列表'}
          aria-pressed={treeOpen} onClick={() => setTreeOpen(value => !value)}><FolderTree size={15} /></ActionButton>}
        <div className="cg-preview-tabs" role="tablist" aria-label="已打开文件">
          {tabs.map((value, tabIndex) => <div className="cg-preview-tab" key={value} data-active={value === path}
            onContextMenu={event => {
              event.preventDefault(); event.stopPropagation();
              setTabMenu({ x: event.clientX, y: event.clientY, path: value });
            }}>
            <button ref={value === path ? active : undefined} type="button" role="tab" id={panelId + '-tab-' + tabIndex}
              aria-controls={panelId} aria-selected={value === path} tabIndex={value === path ? 0 : -1} title={value}
              disabled={busy} onKeyDown={event => keyDown(event, value)} onClick={() => select(value)}>
              <FileIcon filename={value} size={14} /><span>{value.split(/[\\/]/).pop()}</span>
            </button>
            {(onClose || navigation.onCloseTab) && <ActionButton aria-label={'关闭标签 ' + value} disabled={busy}
              onClick={() => close(value)}><X size={12} /></ActionButton>}
          </div>)}
        </div>
        {items.length > 1 && <div className="cg-preview-file-step" aria-label="预览文件导航">
          <ActionButton aria-label="上一个文件" disabled={busy || index <= 0}
            onClick={() => select(items[index - 1]?.path)}><ChevronLeft size={14} /></ActionButton>
          <ActionButton aria-label="下一个文件" disabled={busy || index < 0 || index >= items.length - 1}
            onClick={() => select(items[index + 1]?.path)}><ChevronRight size={14} /></ActionButton>
        </div>}
      </div>
      {toolbar}
      {error && <p className="cg-preview-error" role="alert">{error}</p>}
      <div className="cg-file-dialog-body" id={panelId} role="tabpanel"
        aria-labelledby={panelId + '-tab-' + tabs.indexOf(path)}>{children}</div>
    </div>
    <ContextMenu position={tabMenu} label="文件标签操作" onClose={() => setTabMenu(null)}>
      <button role="menuitem" disabled={busy} onClick={() => { const target = tabMenu?.path; setTabMenu(null); if (target) { close(target); } }}>关闭此标签</button>
      <button role="menuitem" disabled={busy || tabs.length <= 1} onClick={() => closeGroup('others')}>关闭其他标签</button>
      <button role="menuitem" disabled={busy || tabs.length === 0} onClick={() => closeGroup('all')}>关闭全部标签</button>
      <button role="menuitem" disabled={busy || tabs.indexOf(tabMenu?.path ?? '') <= 0} onClick={() => closeGroup('left')}>关闭左侧标签</button>
      <button role="menuitem" disabled={busy || tabs.indexOf(tabMenu?.path ?? '') < 0 || tabs.indexOf(tabMenu?.path ?? '') >= tabs.length - 1}
        onClick={() => closeGroup('right')}>关闭右侧标签</button>
    </ContextMenu>
  </div>;
}
