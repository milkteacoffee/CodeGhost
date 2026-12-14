import { useEffect, useId, useState, type ReactNode } from 'react';
import { persistentStorage } from '../api/persistentKv';
import { I } from './Icons';
import { Tooltip } from './Tooltip';

interface ConversationSessionGroupProps {
  kind: 'ordinary' | 'project' | 'archived';
  count: number;
  query: string;
  onCreate?: () => void;
  createShortcut?: string;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  children: ReactNode;
}

/** 保留分组折叠与搜索偏好，只在悬浮或键盘操作时显露辅助动作。 */
export function ConversationSessionGroup({ kind, count, query, onCreate, createShortcut, expanded: controlledExpanded, onExpandedChange, children }: ConversationSessionGroupProps) {
  const contentId = useId();
  const storageKey = `codeghost.sidebar-group.${kind}.collapsed.v1`;
  const [collapsed, setCollapsed] = useState(() => {
    const saved = persistentStorage.getItem(storageKey);
    return saved === 'true' || (kind === 'archived' && saved !== 'false');
  });
  const [searchOverride, setSearchOverride] = useState<{ query: string; collapsed: boolean } | null>(null);
  useEffect(() => { if (!query) setSearchOverride(null); }, [query]);
  const expanded = controlledExpanded ?? (query && kind !== 'archived' ? searchOverride?.query !== query || !searchOverride.collapsed : !collapsed);
  const label = kind === 'ordinary' ? '普通对话' : kind === 'project' ? '项目对话' : '已归档历史对话';
  const action = `${expanded ? '收起' : '展开'}${label}`;
  const createLabel = kind === 'ordinary' ? '新建对话' : '新建项目对话';

  const toggle = () => {
    if (onExpandedChange) { onExpandedChange(!expanded); return; }
    if (query && kind !== 'archived') {
      setSearchOverride({ query, collapsed: expanded });
      return;
    }
    setCollapsed(expanded);
    try { persistentStorage.setItem(storageKey, String(expanded)); } catch {}
  };

  return <section className="conversation-session-group" data-kind={kind} aria-label={label}>
    <div className="conversation-group-header group/session-header">
      <button type="button" className="conversation-group-heading" aria-label={action} aria-expanded={expanded} aria-controls={contentId} onClick={toggle}>
        <I name="i-chev-d" size={12} />
        <I name={kind === 'ordinary' ? 'i-chat' : kind === 'project' ? 'i-folder' : 'i-archive'} size={14} />
        <span className="conversation-group-label">{label}</span>
        <span className="conversation-group-count">{count}</span>
      </button>
    {/* 只隐藏视觉而不移除焦点；Tab 进入整行后，同步显示可用操作。 */}
    {onCreate && <span className="conversation-group-action flex shrink-0 opacity-0 transition-opacity duration-200 group-hover/session-header:opacity-100 group-focus-within/session-header:opacity-100 motion-reduce:transition-none">
    <Tooltip label={createLabel} shortcut={createShortcut} placement="right">
      <button type="button" className="icon-btn conversation-group-create" aria-label={createLabel} onClick={onCreate}><I name="i-plus" size={14} /></button>
    </Tooltip>
    </span>}
    </div>
    <div id={contentId} className="conversation-group-content" hidden={!expanded}>{children}</div>
  </section>;
}
