import { memo, useState } from 'react';
import type { Session } from '../data/types';
import { formatSessionTime } from '../store/store';
import { Tooltip } from './Tooltip';
import { I } from './Icons';
import { Folder, MessageSquare } from 'lucide-react';
import { ActionButton } from './ActionTooltip';

interface SessionRowProps {
  session: Session;
  active: boolean;
  managing: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  onCheck: (id: string, checked: boolean) => void;
  onManage: (ids: string[], operation: 'archive' | 'restore' | 'delete') => void;
  onRename?: (id: string, title: string) => void;
  onMove?: (id: string, targetId: string) => void;
}

const STATUS_DOT: Record<Session['status'], string> = { run: '#3ec6ff', done: '#35d07f', pending: 'var(--warning)', err: '#ff5c5c' };

export function ConversationSessionRow({ session, active, managing, selected, onSelect, onCheck, onManage, onRename, onMove }: SessionRowProps) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(session.title);
  return <div className="session-managed-row" draggable={Boolean(onMove && !managing && !renaming && !session.archivedAt && session.status !== 'run')}
    onDragStart={event => event.dataTransfer.setData('application/x-codeghost-session', session.id)}
    onDragOver={event => { if (onMove && event.dataTransfer.types.includes('application/x-codeghost-session')) event.preventDefault(); }}
    onDrop={event => { event.preventDefault(); const id = event.dataTransfer.getData('application/x-codeghost-session'); if (id) onMove?.(id, session.id); }}>
    {renaming && <form className="cg-session-rename" onSubmit={event => { event.preventDefault(); if (title.trim()) { onRename?.(session.id, title.trim().slice(0, 120)); setRenaming(false); } }}>
      <input autoFocus aria-label="会话名称" maxLength={120} value={title} onChange={event => setTitle(event.target.value)} onKeyDown={event => {
        if (event.key === 'Escape') setRenaming(false);
        if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault();
      }} />
      <ActionButton type="submit" className="icon-btn" aria-label="保存会话名称"><I name="i-check" size={14} /></ActionButton>
      <ActionButton className="icon-btn" aria-label="取消重命名" onClick={() => setRenaming(false)}><I name="i-x" size={14} /></ActionButton>
    </form>}
    {managing && <input className="session-checkbox" type="checkbox" aria-label={`选择会话：${session.title}`} disabled={session.status === 'run'} checked={selected} onChange={event => onCheck(session.id, event.target.checked)} />}
    <Tooltip label={session.title} description={`最近消息：${formatSessionTime(session)} · ${session.meta}`} placement="right">
      <button type="button" className={`session-item cg-session-button items-center! border-0 py-2! ${active ? 'active' : ''}`} onClick={() => onSelect(session.id)} aria-pressed={active}>
        {session.workspaceKind === 'project' ? <Folder size={14} className="session-list-icon session-project-icon" aria-hidden="true" />
          : <MessageSquare size={14} className="session-list-icon" aria-hidden="true" />}
        {(session.status === 'run' || session.attention || (active && session.badge[0] === 'warning')) &&
          <i className="s-dot mt-0!" aria-hidden="true" style={{ background: session.badge[0] === 'warning' ? 'var(--warning)' : STATUS_DOT[session.status] }} />}
        {active && session.badge[0] === 'warning' && <span className="sr-only">{session.badge[1]}</span>}
        <span className="s-col min-w-0 pr-1"><span className="s-title">{session.title}</span><span className="s-meta sr-only">{formatSessionTime(session)}</span></span>
      </button>
    </Tooltip>
    {!managing && !renaming && <div className="session-row-actions">
      {onRename && <Tooltip label="重命名会话" placement="right"><button type="button" className="icon-btn" aria-label={`重命名会话：${session.title}`} onClick={() => { setTitle(session.title); setRenaming(true); }}><I name="i-edit" size={12} /></button></Tooltip>}
      <Tooltip label={session.archivedAt ? '恢复会话' : '归档会话'} description={session.status === 'run' ? '请先结束运行中的任务。' : '保留消息和项目文件夹绑定。'} placement="right"><button type="button" className="icon-btn" aria-label={`${session.archivedAt ? '恢复' : '归档'}会话：${session.title}`} disabled={session.status === 'run'} onClick={() => onManage([session.id], session.archivedAt ? 'restore' : 'archive')}><I name={session.archivedAt ? 'i-undo' : 'i-archive'} size={12} /></button></Tooltip>
      <Tooltip label="删除会话" description="确认后删除本机对话记录，不会删除项目文件。" placement="right"><button type="button" className="icon-btn danger" aria-label={`删除会话：${session.title}`} disabled={session.status === 'run'} onClick={() => onManage([session.id], 'delete')}><I name="i-trash" size={12} /></button></Tooltip>
    </div>}
  </div>;
}

export const StableConversationSessionRow = memo(ConversationSessionRow);
