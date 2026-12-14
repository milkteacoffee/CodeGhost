import { Plus, History, RefreshCw, Settings, MessageSquarePlus, FolderOpen } from 'lucide-react';
import { ActionButton, ActionTooltip } from '../components/ActionTooltip';
import type { Snapshot } from './protocol';

/** 每个入口保留独立职责；执行中禁止的动作通过提示说明原因。 */
export function Toolbar({ snapshot, english = false, onHistory, onSplit, onNew, onRefresh, onSettings }: {
  snapshot?: Snapshot; english?: boolean; onNew: () => void; onHistory: () => void; onSplit: () => void;
  onSearch: () => void; onRefresh: () => void; onSettings: () => void; onChanges: () => void;
  onError?: (message: string) => void;
}) {
  const blocked = !snapshot || snapshot.running || snapshot.querying;
  const actions = [
    [Plus, '新建标签页', 'New tab', onSplit, !snapshot],
    [History, '历史会话', 'History', onHistory, blocked],
    [MessageSquarePlus, '新建会话', 'New conversation', onNew, blocked],
    [RefreshCw, '刷新会话', 'Refresh conversation', onRefresh, blocked],
    [Settings, '设置', 'Settings', onSettings, !snapshot],
  ] as const;
  const workspace = snapshot?.workspace || 'CodeGhost';
  const project = workspace.split(/[\\/]/).filter(Boolean).pop() || workspace;
  return <header className="ide-header">
    <ActionTooltip label={workspace}><span className="ide-project-path" tabIndex={0}><FolderOpen size={14} /><span>@{project}</span></span></ActionTooltip>
    <div role="toolbar" aria-label={english ? 'Conversation actions' : '会话工具栏'}>
      {actions.map(([Icon, zh, en, action, disabled]) => <ActionButton key={zh} aria-label={zh}
        hint={disabled ? !snapshot ? english ? 'Connecting to the local workbench' : '正在连接本地工作台'
          : english ? 'Available when the current operation finishes' : '当前操作结束后可用' : english ? en : zh}
        disabled={disabled} onClick={action}><Icon size={15} strokeWidth={1.5} /></ActionButton>)}
    </div>
  </header>;
}
