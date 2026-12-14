import { useState } from 'react';
import { Pencil, Copy, X, ArrowLeft, ArrowRight, RotateCcw } from 'lucide-react';
import { ContextMenu, type ContextMenuPosition } from '../components/ContextMenu';
import { post, request, type Snapshot } from './protocol';

/** 一级标签仅保留名称；管理动作收进右键菜单，最后一个标签不提供关闭。 */
export function PanelTabs({ panels, native = false, onError }: {
  panels?: Snapshot['panels']; native?: boolean; onError?: (value: string) => void;
}) {
  const [menu, setMenu] = useState<(ContextMenuPosition & { id: string }) | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  if (!panels?.length || native) return null;
  const target = panels.find(panel => panel.id === menu?.id);
  async function action(kind: string, title = '') {
    setBusy(true);
    try {
      if (kind === 'close') post('closePanel', { panelId: target?.id });
      else await request('panelAction', { action: kind, panelId: target?.id, label: title });
      setMenu(null); setRenaming(false);
    } catch (cause) { onError?.(cause instanceof Error ? cause.message : '标签操作未完成'); }
    finally { setBusy(false); }
  }
  return <div className="ide-panel-bar"><span className="ide-wordmark">CodeGhost</span><div className="ide-panel-tabs" aria-label="一级标签页" role="tablist">
    {panels.map((panel, index) => <button type="button" role="tab" className="ide-panel-tab" key={panel.id}
      aria-selected={panel.selected} tabIndex={panel.selected ? 0 : -1} draggable={!panel.running}
      onClick={() => post('selectPanel', { panelId: panel.id })}
      onContextMenu={event => { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect();
        setMenu({ x: event.clientX || rect.left, y: event.clientY || rect.bottom, id: panel.id }); setRenaming(false); }}
      onDragStart={event => event.dataTransfer.setData('application/x-codeghost-panel', panel.id)}
      onDragOver={event => { if (event.dataTransfer.types.includes('application/x-codeghost-panel')) event.preventDefault(); }}
      onDrop={event => { event.preventDefault(); const source = event.dataTransfer.getData('application/x-codeghost-panel');
        if (source && source !== panel.id) void request('panelAction', { action: 'moveBefore', panelId: source, label: panel.id }).catch(error => onError?.(String(error))); }}
      onKeyDown={event => {
        if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? panels.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + panels.length) % panels.length;
        post('selectPanel', { panelId: panels[next].id });
        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
      }}>{panel.running && <span className="ide-panel-running" aria-label="执行中" />}{panel.label}</button>)}
  </div><ContextMenu position={menu} label="标签页操作" onClose={() => { if (!busy) setMenu(null); }}>
    {renaming ? <form onSubmit={event => { event.preventDefault(); void action('rename', label); }}>
      <label>标签页名称<input autoFocus value={label} maxLength={80} onChange={event => setLabel(event.target.value)} /></label>
      <button role="menuitem" disabled={busy || !label.trim()}>确定重命名</button>
    </form> : <>
      <button role="menuitem" disabled={busy || !target} onClick={() => { setLabel(target?.label ?? ''); setRenaming(true); }}><Pencil />重命名标签页</button>
      <button role="menuitem" disabled={busy || !target || target.running || panels.length >= 8} onClick={() => void action('duplicate')}><Copy />复制标签页</button>
      <button role="menuitem" disabled={busy || !target || panels.indexOf(target) === 0} onClick={() => void action('moveLeft')}><ArrowLeft />标签左移</button>
      <button role="menuitem" disabled={busy || !target || panels.indexOf(target) === panels.length - 1} onClick={() => void action('moveRight')}><ArrowRight />标签右移</button>
      <button role="menuitem" disabled={busy} onClick={() => void action('reopen')}><RotateCcw />恢复关闭的标签</button>
      {panels.length > 1 && <button role="menuitem" disabled={busy || !target?.closeable} onClick={() => void action('close')}><X />关闭标签页</button>}
    </>}
  </ContextMenu></div>;
}
