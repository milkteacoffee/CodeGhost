// ══════════════════════════════════════════════════
// 左栏：会话、真实任务和已归档历史
// ══════════════════════════════════════════════════
import { type RefObject, useCallback, useEffect, useMemo, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { useAppDispatch, useAppState, useToast, sessionActivityTime } from '../store/store';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import type { Session } from '../data/types';
import { groupConversationSessions, SHOW_ARCHIVED_CONVERSATIONS_EVENT } from '../api/sessionGroups';
import { ConversationSessionGroup } from './ConversationSessionGroup';
import { StableConversationSessionRow } from './ConversationSessionRow';
import { SessionNavigationGroup } from './SessionNavigationGroup';
import './session-groups.css';
import { parseSessionMarkdown, readSessionFile } from '../api/sessionExport';
import { parsePortableSession } from '../api/sessionPortable';
import { parseHandoff, handoffPrompt, type HandoffPackage } from '../api/handoff';
import { HandoffDialog } from './HandoffDialog';
import { useShortcutSettings } from '../api/shortcutSettings';
import { SESSION_SCROLL_TO_LATEST_EVENT } from '../api/sessionTasks';
import { refreshSharedConversations } from '../api/persistentKv';

import { WorkspaceNavigation } from './WorkspaceNavigation';
import { NavigationItem } from './ui/NavigationItem';
import { SessionListToolbar } from './SessionListToolbar';

function sessionSearchText(session: Session): string {
  const messages = session.messages.flatMap(message => [
    message.text,
    message.intro,
    message.plan?.summary,
    ...(message.steps?.map(step => step.text) || []),
    ...(message.rows?.map(row => `${row.text || ''} ${row.path || ''}`) || []),
  ]);
  return [session.title, session.model, session.meta, session.workspacePath, ...messages]
    .filter(Boolean)
    .join('\n')
    .toLocaleLowerCase();
}

function sortNewest(sessions: Session[]): Session[] {
  return sessions.slice().sort((left, right) => (left.listOrder ?? Number.MAX_SAFE_INTEGER) - (right.listOrder ?? Number.MAX_SAFE_INTEGER)
    || sessionActivityTime(right) - sessionActivityTime(left));
}

export function Sidebar({ projectDraftRef }: { projectDraftRef?: RefObject<((path: string) => void) | null> }) {
  const shortcuts = useShortcutSettings();
  const state = useAppState(['sessions', 'sessionId', 'sideTab', 'workspaceRevision', 'draftKind']);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const sessions = state.sessions.work || [];
  const [sessionQuery, setSessionQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const refreshHistory = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try { await refreshSharedConversations(); toast('共享历史已刷新'); }
    catch (error) { toast(error instanceof Error ? error.message : '历史刷新失败，原记录已保留'); }
    finally { setRefreshing(false); }
  };
  const [handoffImport,setHandoffImport]=useState<HandoffPackage>();
  const [managing, setManaging] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  useEffect(() => {
    const showArchived = () => setArchivedExpanded(true);
    window.addEventListener(SHOW_ARCHIVED_CONVERSATIONS_EVENT, showArchived);
    return () => window.removeEventListener(SHOW_ARCHIVED_CONVERSATIONS_EVENT, showArchived);
  }, []);
  useEffect(() => { setSelectedIds([]); setManaging(false); }, [state.sideTab, sessionQuery]);
  const normalizedQuery = sessionQuery.trim().toLocaleLowerCase();

  const activeSessions = useMemo(() => sortNewest(sessions.filter(session => !session.archivedAt)), [sessions]);
  const archivedSessions = useMemo(() => sortNewest(sessions.filter(session => Boolean(session.archivedAt))), [sessions]);
  const visibleActiveSessions = useMemo(() => normalizedQuery ? activeSessions.filter(session => sessionSearchText(session).includes(normalizedQuery)) : activeSessions, [activeSessions, normalizedQuery]);
  const visibleArchivedSessions = useMemo(() => normalizedQuery ? archivedSessions.filter(session => sessionSearchText(session).includes(normalizedQuery)) : archivedSessions, [archivedSessions, normalizedQuery]);
  const conversationGroups = useMemo(() => groupConversationSessions(visibleActiveSessions), [visibleActiveSessions]);
  const visibleSessions = [...visibleActiveSessions, ...visibleArchivedSessions];
  const manageableSessions = [...visibleActiveSessions, ...(archivedExpanded ? visibleArchivedSessions : [])].filter(session => session.status !== 'run');
  const effectiveIds = selectedIds.filter(id => manageableSessions.some(session => session.id === id));
  const archiveIds = effectiveIds.filter(id => visibleActiveSessions.some(session => session.id === id));
  const restoreIds = effectiveIds.filter(id => visibleArchivedSessions.some(session => session.id === id));
  const manageSessions = useCallback((ids: string[], operation: 'archive' | 'restore' | 'delete') => {
    const targets = sessions.filter(session => ids.includes(session.id)
      && (operation === 'delete' || (operation === 'restore' ? Boolean(session.archivedAt) : !session.archivedAt)));
    if (!targets.length) return;
    if (targets.some(session => session.status === 'run')) return toast('运行中的会话不能删除或归档，请先停止任务');
    if (operation === 'delete' && !window.confirm(`确定删除 ${targets.length} 个会话？此操作不可撤销。\n\n${targets.map(session => `• ${session.title}`).join('\n')}\n\n仅删除本机对话记录，不会删除项目文件。`)) return;
    dispatch({ type: 'MANAGE_SESSIONS', payload: { ids: targets.map(session => session.id), operation } });
    setSelectedIds([]);
  }, [sessions, dispatch, toast]);
  const checkSession = useCallback((id: string, checked: boolean) => {
    setSelectedIds(ids => checked ? [...ids, id] : ids.filter(selectedId => selectedId !== id));
  }, []);
  const startProject = (path: string) => {
    if (!state.sessionId && projectDraftRef?.current) {
      dispatch({ type: 'SET', payload: { sideTab: 'sessions' } });
      projectDraftRef.current(path);
      return;
    }
    dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'project', workspacePath: path } });
  };
  const sessionRow = (session: Session) => <StableConversationSessionRow key={session.id} session={session}
    active={state.sideTab !== 'tasks' && state.sessionId === session.id} managing={managing} selected={effectiveIds.includes(session.id)}
    onSelect={switchSession} onCheck={checkSession} onManage={manageSessions} onRename={renameSession}
    onMove={moveSession} />;

  const moveSession = useCallback((id: string, targetId: string) => {
    dispatch({ type: 'MOVE_SESSION', payload: { id, targetId } });
  }, [dispatch]);

  const renameSession = useCallback((id: string, title: string) => {
    dispatch({ type: 'UPDATE_SESSION', payload: { id, patch: { title } } });
  }, [dispatch]);

  const switchSession = useCallback((id: string) => {
    dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id, patch: { attention: false } } });
    dispatch({ type: 'SET', payload: { sessionId: id, sideTab: 'sessions', activeFile: 0, chips: null } });
    window.setTimeout(() => window.dispatchEvent(new Event(SESSION_SCROLL_TO_LATEST_EVENT)), 0);
  }, [dispatch]);



  const importSession = async () => {
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        title: '导入 CodeGhost 会话',
        filters: [{ name: 'CodeGhost 会话', extensions: ['md', 'json'] }],
      });
      if (!selected || Array.isArray(selected)) return;
      const content = await readSessionFile(selected);
      if (selected.toLowerCase().endsWith('.codeghost-handoff.md')) { setHandoffImport(parseHandoff(content)); return; }
      const portable = selected.toLocaleLowerCase().endsWith('.codeghost-session.json');
      const portableData = portable ? parsePortableSession(content) : undefined;
      const imported = portableData ?? parseSessionMarkdown(content);
      const now = new Date();
      dispatch({
        type: 'CREATE_SESSION',
        select: false,
        payload: {
          id: `work-import-${Date.now()}`,
          archivedAt: now.toISOString(),
          title: `${imported.title}（导入）`,
          model: imported.model || '未记录',
          time: ('time' in imported && typeof imported.time === 'string' ? imported.time : '') || now.toLocaleString('zh-CN', { hour12: false }),
          status: 'done',
          badge: ['done', '已导入'],
          meta: imported.sourceWorkspace ? '从会话文件导入 · 原工作区未授权' : '从会话文件导入',
          lastVerification: imported.lastVerification,
          ...(portableData?.memory ? { memory: portableData.memory } : {}),
          ...(portableData?.turnCount !== undefined ? { turnCount: portableData.turnCount } : {}),
          chips: [],
          messages: [
            { t: 'text', text: portable
              ? '此会话从结构化便携文件导入，已恢复消息、计划、工具活动及文件内的会话记忆与累计轮次。记忆中的边界标签已转义；原工作区与运行状态不会恢复，历史验证不代表本机复验。'
              : '此会话从 Markdown 导入，已恢复可读消息和文件内的错误历史。停止观测与恢复路径仅作展示，原工作区与运行状态不会恢复。' },
            ...imported.messages,
          ],
          files: [],
        },
      });
      dispatch({ type: 'SET', payload: { sideTab: 'sessions' } });
      setArchivedExpanded(true);
      toast(`已导入 ${imported.messages.length} 条会话消息`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '会话导入失败');
    }
  };

  return (
    <aside className="sidebar">
      {handoffImport && <HandoffDialog imported={handoffImport} onClose={()=>setHandoffImport(undefined)} onImport={pack=>{
        dispatch({type:'START_NEW_SESSION',payload:{kind:'default',initialPrompt:handoffPrompt(pack)}});setHandoffImport(undefined);
        toast('续办资料已写入新草稿；请先选择项目，审阅后再发送。');
      }} />}
      <WorkspaceNavigation value={state.sideTab} onChange={sideTab => dispatch({ type: 'SET', payload: { sideTab } })}>
        <Tooltip label="新建对话" shortcut={shortcuts.new || undefined} placement="right">
          <NavigationItem className="sidebar-new-conversation" icon={<I name="i-plus" size={16} />}
            onClick={() => dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } })}>新建对话</NavigationItem>
        </Tooltip>
        <NavigationItem icon={<I name="i-folder" size={16} />}
          onClick={() => dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'projects' } })}>项目管理</NavigationItem>
        <NavigationItem icon={<I name="i-blocks" size={16} />}
          onClick={() => dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'skills' } })}>技能与连接器</NavigationItem>
      </WorkspaceNavigation>

      <SessionListToolbar count={visibleSessions.length} query={sessionQuery} onQueryChange={setSessionQuery} managing={managing} onRefresh={() => void refreshHistory()} refreshing={refreshing}
        onManage={() => { setManaging(value => !value); setSelectedIds([]); }} onImport={() => void importSession()} />
      {managing && <div className="session-manage-toolbar">
          <label><input type="checkbox" aria-label="全选当前列表" checked={manageableSessions.length > 0 && effectiveIds.length === manageableSessions.length} disabled={!manageableSessions.length} onChange={event => setSelectedIds(event.target.checked ? manageableSessions.map(session => session.id) : [])} /><span>已选 {effectiveIds.length}</span></label>
          <Tooltip label="批量归档" description="仅归档选中的普通或项目会话，运行中的会话不受影响。" placement="right"><button type="button" className="icon-btn" aria-label="批量归档" disabled={!archiveIds.length} onClick={() => manageSessions(archiveIds, 'archive')}><I name="i-archive" size={13} /></button></Tooltip>
          {archivedExpanded && <Tooltip label="批量恢复" description="仅恢复选中的已归档会话。" placement="right"><button type="button" className="icon-btn" aria-label="批量恢复" disabled={!restoreIds.length} onClick={() => manageSessions(restoreIds, 'restore')}><I name="i-undo" size={13} /></button></Tooltip>}
          <Tooltip label="批量删除" description="确认后删除选中的对话记录，项目文件不受影响。" placement="right"><button type="button" className="icon-btn danger" aria-label="批量删除" disabled={!effectiveIds.length} onClick={() => manageSessions(effectiveIds, 'delete')}><I name="i-trash" size={13} /></button></Tooltip>
      </div>}
      <div className="side-scroll">
          {conversationGroups.projects.map(group => <SessionNavigationGroup searching={Boolean(normalizedQuery)} key={group.key} title={group.name}
            path={group.path} count={group.sessions.length}
            onCreate={managing || !group.path ? undefined : () => startProject(group.path)}>{group.sessions.map(sessionRow)}</SessionNavigationGroup>)}
          {conversationGroups.ordinary.length > 0 && <SessionNavigationGroup searching={Boolean(normalizedQuery)} title="普通对话" count={conversationGroups.ordinary.length}>
          {conversationGroups.ordinary.map(sessionRow)}
          </SessionNavigationGroup>}
          {!visibleActiveSessions.length && !visibleArchivedSessions.length && <div className="empty-side compact">{normalizedQuery ? '没有匹配的会话' : '还没有对话'}</div>}
        {(archivedSessions.length > 0 || archivedExpanded) && <ConversationSessionGroup kind="archived" count={visibleArchivedSessions.length} query={normalizedQuery} expanded={archivedExpanded}
          onExpandedChange={expanded => {
            setArchivedExpanded(expanded);
            if (!expanded) setSelectedIds(ids => ids.filter(id => !archivedSessions.some(session => session.id === id)));
          }}>
          {archivedExpanded && <>
            {!visibleArchivedSessions.length && <div className="empty-side compact">{normalizedQuery ? '没有匹配的已归档会话' : '暂无已归档会话'}</div>}
            {visibleArchivedSessions.map(sessionRow)}
          </>}
        </ConversationSessionGroup>}
      </div>

    </aside>
  );
}
