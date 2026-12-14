import { ActionButton } from '../components/ActionTooltip';
import { useEffect, useRef, useState } from 'react';
import { Star, Pencil, Download, GitBranch, Archive, Trash2, RefreshCw, X, Folder, MessageSquare } from 'lucide-react';
import { workspaceRequest } from './Management';
import { request } from './protocol';
import { PanelState } from './PanelState';
import { SegmentedControl } from '../components/SegmentedControl';
import { HistoryPreview } from './HistoryPreview';
import { Tooltip } from '../components/Tooltip';

interface SessionEntry { id: string; title: string; updatedAt?: string; revision: string; archived: boolean; pinned: boolean; unread: boolean;
  workspaceKind: string; workspacePath: string; canContinue: boolean; canManage: boolean }
interface HistoryList { sessions: SessionEntry[]; total: number; nextCursor: string | null }
export function History({ onClose, currentSessionId }: { onClose: () => void; currentSessionId?: string }) {
  const [sessions, setSessions] = useState<SessionEntry[]>([]);
  const [archived, setArchived] = useState(false);
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<'all' | 'default' | 'project'>('all');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [preview, setPreview] = useState('');
  const generation = useRef(0);
  const pending = useRef(0);
  const [edit, setEdit] = useState('');
  const [title, setTitle] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeTitle, setNoticeTitle] = useState('本地记录读取失败');
  const [busy, setBusy] = useState(false);
  async function load(cursor?: string) {
    const token = ++generation.current;
    try {
      const data = await workspaceRequest<HistoryList>({ action: 'sessionList', scope: 'all', kind, query: filter, archived, ...(cursor ? { cursor } : {}) });
      if (token !== generation.current) return;
      if (!Number.isSafeInteger(data.total) || !Array.isArray(data.sessions)) throw new Error('当前本地核心尚不支持全部历史，请同步更新PC程序与插件');
      setSessions(previous => cursor ? [...previous, ...data.sessions] : data.sessions);
      setNextCursor(data.nextCursor); setTotal(data.total);
    } catch (error) { if (token === generation.current) throw error; }
  }
  async function run(action: () => Promise<void>, title = '本次操作未完成') {
    pending.current++; setBusy(true); setNotice('');
    try { await action(); } catch (error) { setNoticeTitle(title); setNotice(error instanceof Error ? error.message : '操作未完成'); }
    finally { pending.current--; setBusy(pending.current > 0); }
  }
  useEffect(() => {
    generation.current++; setSessions([]); setNextCursor(null); setTotal(0);
    const timer = setTimeout(() => void run(() => load(), '本地记录读取失败'), 150);
    return () => { clearTimeout(timer); generation.current++; };
  }, [archived, kind, filter]);
  async function act(item: SessionEntry, action: string, fields: Record<string, unknown> = {}) {
    const result = await workspaceRequest<{ content?: string; title?: string; sessionId?: string }>({ action,
      sessionId: item.id, revision: item.revision, ...fields });
    if (result.content) await request('export', { title: result.title, content: result.content });
    if (result.sessionId) { await request('openSession', { sessionId: result.sessionId }); onClose(); }
    else { setEdit(''); await load(); }
  }
  if (preview) return <HistoryPreview sessionId={preview} onBack={() => setPreview('')} onOpen={onClose} />;
  return <section className="ide-history" aria-label="历史会话">
    <div className="settings-title"><h2>历史会话</h2><div className="compact-actions"><ActionButton aria-label="刷新历史" disabled={busy} onClick={() => void run(load, '本地记录读取失败')}><RefreshCw size={14} /></ActionButton><ActionButton aria-label="关闭历史" onClick={onClose}><X size={15} /></ActionButton></div></div>
    <SegmentedControl label="会话类型" value={kind} onChange={setKind} options={[
      { value: 'all', label: '全部' }, { value: 'default', label: '普通对话' }, { value: 'project', label: '项目对话' }]} />
    <p className="history-scope">PC与插件共享历史 · 已载入 {sessions.length} / {total}</p>
    <div className="field-action"><input autoFocus aria-label="搜索历史" placeholder="搜索会话或项目路径" maxLength={200} value={filter} onChange={event => setFilter(event.target.value)} />
      <button aria-pressed={archived} disabled={busy} onClick={() => setArchived(value => !value)}>{archived ? '返回会话' : '归档'}</button></div>
    {notice && <PanelState kind="error" title={noticeTitle} description={notice} onRetry={() => void run(load, '本地记录读取失败')} />}
    {busy && <PanelState kind="loading" title="正在读取会话…" />}
    {sessions.map(item => <article className="ide-history-entry" key={item.id}
      draggable={!busy && !archived && item.canManage} onDragStart={event => event.dataTransfer.setData('application/x-codeghost-session', item.id)}
      onDragOver={event => { if (!archived && event.dataTransfer.types.includes('application/x-codeghost-session')) event.preventDefault(); }}
      onDrop={event => { event.preventDefault(); const source = sessions.find(session => session.id === event.dataTransfer.getData('application/x-codeghost-session'));
        if (source && source.id !== item.id && source.canManage && item.canManage) void run(() => act(source, 'sessionMove', { targetSessionId: item.id })); }}>
      {edit === item.id ? <form className="field-action" onSubmit={event => { event.preventDefault(); void run(() => act(item, 'sessionRename', { title })); }}>
        <input autoFocus aria-label="会话名称" value={title} maxLength={120} onChange={event => setTitle(event.target.value)} /><button disabled={busy}>保存</button><button type="button" onClick={() => setEdit('')}>取消</button></form>
        : <button className="history-title" aria-current={item.id === currentSessionId ? 'true' : undefined} disabled={busy}
          onClick={() => item.canContinue ? void run(async () => { await request('openSession', { sessionId: item.id }); onClose(); }) : setPreview(item.id)}>
          {item.workspaceKind === 'project' ? <Folder size={14} className="history-project-icon" /> : <MessageSquare size={14} />}
          {item.pinned && <Star size={12} />}<span>{item.title}</span>{item.unread && <i className="unread-dot" />}</button>}
      <Tooltip label={item.workspacePath || '未绑定项目'}><p className="history-scope">{item.workspaceKind === 'project' ? '项目对话' : '普通对话'}{item.workspacePath ? ` · ${item.workspacePath}` : ''}{!item.canContinue ? ' · 预览' : ''}</p></Tooltip>
      <div className="history-meta"><small>{item.updatedAt ? new Date(item.updatedAt).toLocaleString() : ''}</small>{item.canManage && <div className="compact-actions">
        <ActionButton aria-label={'收藏 ' + item.title} aria-pressed={item.pinned} disabled={busy || !item.canManage} onClick={() => void run(() => act(item, 'sessionPin', { pinned: !item.pinned }))}><Star size={13} /></ActionButton>
        <ActionButton aria-label={'重命名 ' + item.title} disabled={busy || !item.canManage} onClick={() => { setEdit(item.id); setTitle(item.title); }}><Pencil size={13} /></ActionButton>
        <ActionButton aria-label={'导出 ' + item.title} disabled={busy || !item.canManage} onClick={() => void run(() => act(item, 'sessionExport'))}><Download size={13} /></ActionButton>
        <ActionButton aria-label={'分叉 ' + item.title} disabled={busy || !item.canContinue} onClick={() => void run(() => act(item, 'sessionFork'))}><GitBranch size={13} /></ActionButton>
        <ActionButton aria-label={(archived ? '恢复 ' : '归档 ') + item.title} disabled={busy || !item.canManage} onClick={() => void run(() => act(item, 'sessionArchive', { archived: !archived }))}><Archive size={13} /></ActionButton>
        <ActionButton aria-label={'删除 ' + item.title} disabled={busy || !item.canManage} onClick={() => void run(() => act(item, 'sessionDelete'))}><Trash2 size={13} /></ActionButton>
      </div>}</div>
    </article>)}
    {nextCursor && <button disabled={busy} onClick={() => void run(() => load(nextCursor), '历史分页读取失败')}>加载更多会话</button>}
    {!busy && !notice && !sessions.length
      && <PanelState title={filter ? '没有匹配的会话' : '暂无会话'} />}
  </section>;
}
