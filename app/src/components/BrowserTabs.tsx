import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Bot, CircleAlert, Globe2, Pin, Plus, X } from 'lucide-react';
import { MAX_TABS } from '../api/browserTabs';
import { BoundedSelect } from './BoundedSelect';
import type { useEmbeddedBrowser } from './useEmbeddedBrowser';

type Browser = ReturnType<typeof useEmbeddedBrowser>;
type Tab = Browser['tabs'][number];
type TabsProps = Pick<Browser, 'tabs' | 'activeId' | 'selectTab' | 'moveTab' | 'available'> & {
  onClose: (id: string) => void;
  onNew: () => void;
};

function tabName(tab: Tab) {
  return tab.snapshot.title || (tab.snapshot.url && new URL(tab.snapshot.url).host) || '新标签页';
}

export function BrowserTabs({ tabs, activeId, selectTab, moveTab, onClose, onNew, available }: TabsProps) {
  const list = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean }>();
  const [overflow, setOverflow] = useState(false);
  const currentIndex = tabs.findIndex(tab => tab.id === activeId);
  const pinnedCount = tabs.filter(tab => tab.pinned).length;
  useLayoutEffect(() => {
    const strip = list.current;
    if (!strip) return;
    const measure = () => {
      if (!strip.clientWidth) return;
      // 箭头占位不能使标签溢出判断来回跳动。
      const picker = strip.parentElement?.querySelector<HTMLElement>('.browser-tab-picker');
      const extra = picker ? picker.offsetWidth + parseFloat(getComputedStyle(strip.parentElement!).columnGap) : 0;
      setOverflow(strip.scrollWidth > strip.clientWidth + extra);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [tabs.length, pinnedCount, overflow]);
  useLayoutEffect(() => {
    list.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId, currentIndex, tabs.length, overflow]);

  const move = (from: Tab, target: Tab, after: boolean) => {
    if (target.id === from.id || target.pinned !== from.pinned) return;
    const next = tabs[tabs.indexOf(target) + 1];
    moveTab(from.id, after ? (next?.pinned === target.pinned ? next.id : '') : target.id);
  };
  const key = (event: KeyboardEvent<HTMLButtonElement>, tab: Tab, index: number) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Delete') {
      event.preventDefault();
      if (!tab.pinned) onClose(tab.id);
      return;
    }
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!delta && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    if (event.shiftKey && delta) {
      const target = tabs[index + delta];
      if (target) move(tab, target, delta > 0);
      return;
    }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + delta + tabs.length) % tabs.length;
    selectTab(tabs[next].id);
    list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
  };
  // WebView2 原生文件拖放会拦截 HTML drop，只在当前标签栏内捕获指针。
  const hit = (event: PointerEvent<HTMLButtonElement>, tab: Tab) => {
    const element = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.browser-tab');
    if (!element || element.parentElement !== list.current) return;
    const target = tabs[Number(element.dataset.index)];
    if (target && target.id !== tab.id && target.pinned === tab.pinned) return target;
  };
  const clear = () => { pointer.current = null; setDrop(undefined); };
  return <div className="browser-tab-row">
    <div ref={list} className="browser-tabs" role="tablist" aria-label="网页标签页"
      onWheel={event => {
        if (!event.ctrlKey && !event.deltaX && list.current) list.current.scrollLeft += event.deltaY;
      }}>
      {tabs.map((tab, index) => {
        const selected = tab.id === activeId;
        const name = tabName(tab);
        const pending = ['creating', 'loading', 'interactive'].includes(tab.snapshot.phase);
        const Icon = tab.agent ? Bot : tab.pinned ? Pin : tab.snapshot.phase === 'error' ? CircleAlert : Globe2;
        const hint = (tab.agent ? (tab.working ? 'Agent 正在检索 · ' : 'Agent · ') : tab.pinned ? '已固定 · ' : '') + name;
        return <div key={tab.id} role="presentation" className="browser-tab" data-index={index}
          data-selected={selected} data-agent={tab.agent} data-pinned={tab.pinned} data-working={tab.working}
          data-loading={pending} data-drop={drop?.id === tab.id ? (drop.after ? 'after' : 'before') : undefined}>
          <button type="button" role="tab" id={'browser-tab-' + tab.id} aria-selected={selected}
            aria-controls="browser-current-page" aria-label={hint} title={hint} tabIndex={selected ? 0 : -1}
            aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight" onKeyDown={event => key(event, tab, index)}
            onClick={() => selectTab(tab.id)}
            onAuxClick={event => { if (event.button === 1 && !tab.pinned) onClose(tab.id); }}
            onPointerDown={event => {
              if (event.button === 1) event.preventDefault();
              if (event.button !== 0 || !event.isPrimary) return;
              pointer.current = event.pointerId;
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => {
              if (event.pointerId !== pointer.current) return;
              const target = hit(event, tab);
              setDrop(target ? { id: target.id, after: tabs.indexOf(target) > index } : undefined);
            }}
            onPointerUp={event => {
              if (event.pointerId !== pointer.current) return;
              const target = hit(event, tab);
              clear();
              if (target) move(tab, target, tabs.indexOf(target) > index);
            }}
            onPointerCancel={clear} onLostPointerCapture={clear}>
            <Icon size={14} aria-hidden="true" />
            <span className="browser-tab-title" dir="auto">{name}</span>
          </button>
          {!tab.pinned && <button type="button" className="icon-btn browser-tab-close"
            aria-label={selected ? '关闭网页并清除浏览会话' : '关闭标签页 ' + name}
            title={selected ? '关闭标签页 (Ctrl+W)' : '关闭标签页'} tabIndex={selected ? 0 : -1}
            onClick={() => onClose(tab.id)}><X size={13} /></button>}
        </div>;
      })}
    </div>
    {overflow && <BoundedSelect className="browser-tab-picker" aria-label="所有网页标签页"
      title={'查看全部 ' + tabs.length + ' 个标签页'} value={activeId} onChange={event => selectTab(event.target.value)}>
      {tabs.map((tab, index) => <option key={tab.id} value={tab.id}>
        {index + 1}. {tab.agent ? 'Agent · ' : tab.pinned ? '已固定 · ' : ''}{tabName(tab)}
      </option>)}
    </BoundedSelect>}
    <button type="button" className="icon-btn browser-tab-add" disabled={!available || tabs.length >= MAX_TABS}
      aria-label="新建标签页" aria-keyshortcuts="Control+t"
      title={tabs.length >= MAX_TABS ? '最多打开 ' + MAX_TABS + ' 个标签页' : '新建标签页 (Ctrl+T)'} onClick={onNew}>
      <Plus size={16} />
    </button>
  </div>;
}
