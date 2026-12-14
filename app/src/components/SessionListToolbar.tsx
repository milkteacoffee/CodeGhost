import { useEffect, useRef, useState } from 'react';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import './session-list-toolbar.css';

/** 搜索只在需要时展开；收起同时清除筛选，避免隐藏的查询影响会话列表。 */
export function SessionListToolbar({ count, query, onQueryChange, managing, onManage, onImport, onRefresh, refreshing = false }: {
  count: number; query: string; onQueryChange: (query: string) => void;
  managing: boolean; onManage: () => void; onImport: () => void;
  onRefresh?: () => void; refreshing?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setExpanded(false); onQueryChange(''); };
  useEffect(() => {
    if (!expanded) return;
    input.current?.focus();
    // 冒泡阶段再收起：会话行先处理点击，避免清除筛选后误选重排的行。
    const outside = (event: MouseEvent) => {
      // 展开时搜索SVG会被关闭图标替换，原始target可能已脱离DOM；事件路径仍保留真实归属。
      const path = event.composedPath();
      const groupToggle = path.some(target => target instanceof Element && target.matches('.conversation-group-heading, .session-folder-toggle, .project-session-group > summary'));
      // 分组展开只改变列表可见性；保留查询，才能展开后继续选择匹配的归档记录。
      const togglePanel = path.some(target => target instanceof Element && target.matches('[aria-controls="sidebar-panel"],[aria-controls="review-panel"]'));
      if (root.current && !path.includes(root.current) && !groupToggle && !togglePanel) close();
    };
    document.addEventListener('click', outside);
    return () => document.removeEventListener('click', outside);
  }, [expanded, onQueryChange]);
  return <div ref={root} className="session-list-toolbar" data-searching={expanded}>
    {expanded ? <div className="session-search session-search-inline">
      <I name="i-search" size={13} />
      <input ref={input} type="search" value={query} aria-label="搜索会话、任务或历史" placeholder="搜索会话"
        onChange={event => onQueryChange(event.target.value)} onKeyDown={event => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.stopPropagation(); close(); trigger.current?.focus();
          }
        }} />
    </div> : <span className="session-list-count" title={count + ' 个会话'}>{count}<span> 个会话</span></span>}
    <div className="session-list-tools">
      {!managing && onRefresh && <Tooltip label="刷新PC与插件共享历史" placement="right"><button type="button" className="icon-btn" aria-label="刷新共享历史" disabled={refreshing} onClick={onRefresh}><I name="i-refresh" size={14} /></button></Tooltip>}
      <Tooltip label={expanded ? '收起搜索' : '搜索会话'} placement="right">
        <button ref={trigger} type="button" className="icon-btn" aria-label={expanded ? '收起会话搜索' : '搜索会话'} aria-expanded={expanded}
          onClick={() => expanded ? close() : setExpanded(true)}><I name={expanded ? 'i-x' : 'i-search'} size={14} /></button>
      </Tooltip>
      <Tooltip label={managing ? '退出批量管理' : '批量管理'} placement="right">
        <button type="button" className="icon-btn" aria-label={managing ? '退出批量管理' : '批量管理'} aria-pressed={managing} onClick={onManage}><I name={managing ? 'i-x' : 'i-sliders'} size={14} /></button>
      </Tooltip>
      {!managing && <Tooltip label="导入会话" placement="right"><button type="button" className="icon-btn" aria-label="导入会话" onClick={onImport}><I name="i-doc" size={14} /></button></Tooltip>}
    </div>
  </div>;
}
