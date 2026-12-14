import { useId, useState, type ReactNode } from 'react';
import { ChevronRight, Folder, MessageSquare, Plus } from 'lucide-react';
import { Tooltip } from './Tooltip';

export function SessionNavigationGroup({ title, count, path, searching, onCreate, children }: {
  title: string; count: number; path?: string; searching?: boolean; onCreate?: () => void; children: ReactNode;
}) {
  const heading = useId();
  const [collapsed, setCollapsed] = useState(false);
  const expanded = Boolean(searching) || !collapsed;
  return <section className="conversation-session-group min-w-0 py-1.5" aria-labelledby={heading} data-project-path={path}>
    <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-xs text-muted">
      <h2 id={heading} className="session-group-title m-0 min-w-0 flex-1 text-xs font-medium">
        <Tooltip label={title} description={path} placement="right">
          <button type="button" className="session-folder-toggle" aria-label={title + '分组'} aria-expanded={expanded}
            aria-controls={heading + '-list'} aria-disabled={searching || undefined}
            onClick={() => { if (!searching) setCollapsed(value => !value); }}>
            <ChevronRight className="session-disclosure" size={12} aria-hidden="true" />
            {path ? <Folder size={14} className="session-project-icon" aria-hidden="true" /> : <MessageSquare size={14} aria-hidden="true" />}
            <span className="truncate">{title}</span>
          </button>
        </Tooltip>
      </h2>
      {onCreate ? <Tooltip label="在此项目中新建对话" description={path} placement="right">
        <button type="button" className="session-create icon-btn" aria-label={'在 ' + title + ' 中新建对话'} onClick={onCreate}>
          <Plus size={15} aria-hidden="true" />
        </button>
      </Tooltip> : count > 1 && <span className="shrink-0 tabular-nums" aria-label={`${count} 个会话`}>{count}</span>}
    </div>
    <div id={heading + '-list'} hidden={!expanded}>{children}</div>
  </section>;
}
