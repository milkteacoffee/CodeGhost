import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Session } from '../data/types';
import type { HistorySearchResult } from '../api/historyTypes';
import { readHistorySource, searchHistory } from '../api/historyStore';
import { abortable, createRequestDeadline } from '../api/requestDeadline';
import { readingChatTask, CHAT_TASK_LABELS, CHAT_TASK_PAGE_SIZE, chatTaskOutline, visibleChatTasks } from '../lib/chatTaskOutline';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { CHAT_SCROLL_LATEST_EVENT } from '../lib/chatScrollFollow';
import './chat-task-navigation.css';

interface Props {
  session: Session; scrollRef: RefObject<HTMLDivElement | null>; contentRef: RefObject<HTMLDivElement | null>;
  followLatestRef: RefObject<boolean>;
  onReveal: (index: number, signal?: AbortSignal) => Promise<void>; onPause: () => void; onLatest: () => void;
}
const HISTORY_NAVIGATION_TIMEOUT_MS = 15_000;

/** 只控制阅读位置；分页读取使用现有来源校验，不发送模型或恢复历史操作。 */
export function ChatTaskNavigation({ session, scrollRef, contentRef, followLatestRef, onReveal, onPause, onLatest }: Props) {
  const tasks = useMemo(() => chatTaskOutline(session), [session.messages, session.status]);
  const [expanded, setExpanded] = useState(false);
  const slot = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(Math.max(0, Math.ceil(tasks.length / CHAT_TASK_PAGE_SIZE) - 1));
  const [active, setActive] = useState(tasks.at(-1)?.index ?? -1);
  const [target, setTarget] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState<HistorySearchResult>();
  const [searchedQuery, setSearchedQuery] = useState('');
  const generation = useRef(0);
  const pending = useRef(false);
  const alive = useRef(true);
  const listRef = useRef<HTMLOListElement>(null);
  const selectedAnchor = useRef<{ index: number; scrollTop: number; message?: Session['messages'][number] } | undefined>(undefined);
  const visible = useMemo(() => visibleChatTasks(tasks, query, page), [tasks, query, page]);
  const current = tasks.find(task => task.index === active);

  const close = () => {
    generation.current++;
    pending.current = false;
    setTarget(undefined); setBusy(false); setExpanded(false); setQuery(''); setResults(undefined); setError('');
  };
  useEffect(() => {
    if (!expanded) return;
    filter.current?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !slot.current?.contains(event.target)) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [expanded]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++; }; }, []);
  useEffect(() => {
    if (expanded && current && !query && !results) setPage(Math.floor((current.ordinal - 1) / CHAT_TASK_PAGE_SIZE));
  }, [active, expanded]);
  useLayoutEffect(() => {
    const selected = listRef.current?.querySelector<HTMLElement>('[aria-current="location"]');
    const viewport = listRef.current?.parentElement;
    if (!viewport) return;
    if (!selected) { viewport.scrollTop = 0; return; }
    const bounds = selected.getBoundingClientRect(), visibleBounds = viewport.getBoundingClientRect();
    if (bounds.top < visibleBounds.top) viewport.scrollTop -= visibleBounds.top - bounds.top;
    else if (bounds.bottom > visibleBounds.bottom) viewport.scrollTop += bounds.bottom - visibleBounds.bottom;
  }, [active, visible.page, query, results, expanded]);
  useEffect(() => {
    if (!expanded) return;
    const viewport = scrollRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (followLatestRef.current) {
        selectedAnchor.current = undefined; setActive(tasks.at(-1)?.index ?? -1); return;
      }
      const bounds = viewport.getBoundingClientRect();
      const positions = Array.from(content.querySelectorAll<HTMLElement>('[data-chat-task-index]'))
        .map(element => ({ index: Number(element.dataset.chatTaskIndex), top: element.getBoundingClientRect().top }));
      if (selectedAnchor.current && session.messages[selectedAnchor.current.index] === selectedAnchor.current.message
        && Math.abs(viewport.scrollTop - selectedAnchor.current.scrollTop) <= 1) {
        setActive(selectedAnchor.current.index); return;
      }
      selectedAnchor.current = undefined;
      setActive(readingChatTask(positions, { top: bounds.top, height: bounds.height,
        atEnd: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4,
        lastIndex: tasks.at(-1)?.index ?? -1 }));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const latest = () => { selectedAnchor.current = undefined; schedule(); };
    viewport.addEventListener('scroll', schedule, { passive: true });
    viewport.addEventListener(CHAT_SCROLL_LATEST_EVENT, latest);
    const observer = new ResizeObserver(schedule);
    observer.observe(content);
    schedule();
    return () => { viewport.removeEventListener('scroll', schedule); viewport.removeEventListener(CHAT_SCROLL_LATEST_EVENT, latest);
      observer.disconnect(); cancelAnimationFrame(frame); };
  }, [expanded, session.messages, scrollRef, contentRef, followLatestRef, tasks]);

  useLayoutEffect(() => {
    if (target === undefined) return;
    const element = contentRef.current?.querySelector<HTMLElement>(`[data-chat-message-index="${target}"]`);
    if (!element) return;
    onPause();
    element.scrollIntoView({ block: 'start', behavior: 'auto' });
    element.focus({ preventScroll: true });
    const index = tasks.findLast(task => task.index <= target)?.index ?? target;
    selectedAnchor.current = { index, scrollTop: scrollRef.current?.scrollTop ?? 0, message: session.messages[index] };
    setActive(index);
    setTarget(undefined);
    close();
  }, [target, session.messages, contentRef, onPause]);

  const navigate = async (index: number, sourceId?: string) => {
    if (pending.current) return;
    const token = ++generation.current;
    pending.current = true; setBusy(true); setError(''); onPause();
    const deadline = createRequestDeadline(HISTORY_NAVIGATION_TIMEOUT_MS, undefined, new Error('历史读取超过15秒，请重试；原记录保留'));
    try {
      if (sourceId) await abortable(readHistorySource(session.workspacePath || '', session.id, sourceId), deadline.signal);
      if (!alive.current || generation.current !== token) return;
      await abortable(onReveal(index, deadline.signal), deadline.signal);
      if (alive.current && generation.current === token) { setTarget(index); }
    } catch (cause) {
      if (alive.current && generation.current === token) setError(`无法定位历史：${String(cause)}`);
    } finally {
      deadline.dispose();
      if (alive.current && generation.current === token) { pending.current = false; setBusy(false); }
    }
  };
  const search = async (cursor?: string) => {
    if (pending.current || !query.trim()) return;
    const token = ++generation.current;
    pending.current = true; setBusy(true); setError('');
    const deadline = createRequestDeadline(HISTORY_NAVIGATION_TIMEOUT_MS, undefined, new Error('历史检索超过15秒，请缩小关键词后重试'));
    try {
      const result = await abortable(searchHistory(session.workspacePath || '', session.id, query.trim(), { limit: 24, cursor }), deadline.signal);
      if (alive.current && generation.current === token) { setResults(result); setSearchedQuery(query.trim()); }
    } catch (cause) {
      if (alive.current && generation.current === token) setError(`历史检索失败：${String(cause)}`);
    } finally {
      deadline.dispose();
      if (alive.current && generation.current === token) { pending.current = false; setBusy(false); }
    }
  };
  const move = (direction: number) => {
    const position = tasks.findIndex(task => task.index === active);
    const next = tasks[Math.min(tasks.length - 1, Math.max(0, position + direction))];
    if (next) { setPage(Math.floor((next.ordinal - 1) / CHAT_TASK_PAGE_SIZE)); void navigate(next.index); }
  };

  if (!tasks.length) return null;
  return <div ref={slot} className="chat-task-nav-slot" onKeyDown={event => {
    if (expanded && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault(); event.stopPropagation(); close(); toggle.current?.focus();
    }
  }}>
    <Tooltip label="查找对话" placement="bottom" suppressed={expanded}><button ref={toggle} type="button" className="icon-btn"
      aria-expanded={expanded} aria-label={expanded ? '收起任务导航' : '展开任务导航'}
      onClick={() => { if (expanded) close(); else setExpanded(true); }}>
      <I name="i-search" size={15} />
    </button></Tooltip>
    {expanded && <nav className="chat-task-nav is-expanded" aria-label="对话任务历史">
    <div className="chat-task-nav-head"><strong>查找对话</strong>
      <button type="button" aria-label="关闭对话查找" className="icon-btn" onClick={() => { close(); toggle.current?.focus(); }}>
        <I name="i-x" size={14} />
      </button></div>
    <div className="chat-task-reading" title={`阅读位置：第 ${current?.ordinal || 1} / ${tasks.length} 项，不表示任务完成率`}>
      <progress max={tasks.length} value={current?.ordinal || 1} aria-label="任务历史阅读位置" />
      <span className="chat-task-nav-copy">{current?.ordinal || 1} / {tasks.length}</span>
    </div>
    <form className="chat-task-filter" onSubmit={event => { event.preventDefault(); void search(); }}>
      <input ref={filter} aria-label="筛选历史任务标题" value={query} maxLength={160} placeholder="查找历史…"
        onChange={event => { generation.current++; pending.current = false; setBusy(false); setQuery(event.target.value); setPage(0); setResults(undefined); setError(''); }} />
      <button type="submit" aria-label="搜索完整历史原文" title="在当前会话全部已保存原文中搜索" disabled={busy || !query.trim()}><I name="i-search" size={13} /></button>
    </form>
    <div className="chat-task-nav-scroll">
      {results ? <div className="chat-history-hits" aria-label="完整历史检索结果">
        <p>原文匹配 · {results.items.length} 项{results.nextCursor ? '（可续页）' : ''}</p>
        {results.items.map(hit => <button type="button" key={hit.sourceId} disabled={busy} title={hit.excerpt}
          onClick={() => void navigate(hit.position, hit.sourceId)}><small>第 {hit.position + 1} 条消息</small><span>{hit.excerpt}</span></button>)}
        {!results.items.length && <p>未找到匹配原文</p>}
        {results.nextCursor && <button type="button" disabled={busy || searchedQuery !== query.trim()}
          onClick={() => void search(results.nextCursor)}>下一页匹配</button>}
        <button type="button" onClick={() => setResults(undefined)}>返回任务目录</button>
      </div> : <><ol className="chat-task-list" ref={listRef}>
        {visible.items.map(task => <li key={task.index} data-state={task.state}>
          <Tooltip label={`${task.ordinal}. ${task.title}`} description={`${CHAT_TASK_LABELS[task.state]}${task.time ? ` · ${task.time}` : ''}${task.archived ? ' · 点击读取历史页' : ''}`}
            placement="right" delay={100}><button type="button" disabled={busy} aria-current={active === task.index ? 'location' : undefined}
            aria-label={`第${task.ordinal}项：${task.title}，${CHAT_TASK_LABELS[task.state]}`}
            onClick={() => void navigate(task.index)}>
            <span className="chat-task-dot" aria-hidden="true">{task.ordinal}</span>
            <span className="chat-task-nav-copy"><span className="chat-task-title">{task.title}</span>
              <small>{CHAT_TASK_LABELS[task.state]}{task.time ? ` · ${task.time}` : ''}</small></span>
          </button></Tooltip>
        </li>)}
      </ol>{!visible.total && <p className="chat-task-empty">目录标题未匹配；可点击搜索查看完整原文。</p>}
      {visible.pages > 1 && <div className="chat-task-pages"><button type="button" disabled={visible.page === 0}
        aria-label="更早的任务目录" onClick={() => setPage(visible.page - 1)}>‹</button><small>{visible.page + 1}/{visible.pages}</small>
        <button type="button" disabled={visible.page + 1 === visible.pages} aria-label="更晚的任务目录"
          onClick={() => setPage(visible.page + 1)}>›</button></div>}</>}
    </div>
    {busy && <p className="chat-task-notice" role="status">正在读取…</p>}
    {error && <p className="chat-task-notice is-error" role="alert">{error}</p>}
    <div className="chat-task-nav-actions"><button type="button" disabled={busy || active === tasks[0].index}
      aria-label="上一个历史任务" onClick={() => move(-1)}>↑</button><button type="button" disabled={busy || active === tasks.at(-1)?.index}
      aria-label="下一个历史任务" onClick={() => move(1)}>↓</button>
      <button type="button" className="chat-task-latest" aria-label="返回最新对话" title="返回最新对话并继续跟随输出"
        onClick={() => { selectedAnchor.current = undefined; setActive(tasks.at(-1)!.index); onLatest(); close(); toggle.current?.focus(); }}>
        <I name="i-chev-d" size={14} /><span className="chat-task-nav-copy">最新</span></button></div>
  </nav>}</div>;
}
