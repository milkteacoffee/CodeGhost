import { useId, type ReactNode } from 'react';
import { Folder, MessageSquare } from 'lucide-react';
import { Tooltip } from './Tooltip';

export function SessionNavigationGroup({ title, count, path, children }: {
  title: string; count: number; path?: string; children: ReactNode;
}) {
  const heading = useId();
  return <section className="conversation-session-group min-w-0 py-1.5" aria-labelledby={heading} data-project-path={path}>
    <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-xs text-muted">
      <Tooltip label={title} description={path} placement="right"><h2 id={heading} className="session-group-title m-0 min-w-0 text-xs font-medium">
        {path ? <Folder size={14} className="session-project-icon" aria-hidden="true" /> : <MessageSquare size={14} aria-hidden="true" />}
        <span className="truncate">{title}</span></h2></Tooltip>
      {count > 1 && <span className="shrink-0 tabular-nums" aria-label={`${count} 个会话`}>{count}</span>}
    </div>
    {children}
  </section>;
}
