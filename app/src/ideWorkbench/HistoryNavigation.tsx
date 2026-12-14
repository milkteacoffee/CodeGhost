import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Search, X } from 'lucide-react';
import { CHAT_TASK_LABELS, CHAT_TASK_PAGE_SIZE, readingChatTask, visibleChatTasks } from '../lib/chatTaskOutline';
import { ideHistoryOutline } from './historyOutline';
import { CHAT_SCROLL_LATEST_EVENT } from '../lib/chatScrollFollow';
import { Tooltip } from '../components/Tooltip';
import type { Turn } from './protocol';
import '../components/chat-task-navigation.css';
import './history-navigation.css';

interface Props {
  turns: Turn[]; running: boolean; before: number | null; loading: boolean;
  scrollRef: RefObject<HTMLDivElement | null>; contentRef: RefObject<HTMLDivElement | null>;
  followingRef: RefObject<boolean>; onPause: () => void; onLatest: () => void; onEarlier: () => void;
}

/** 左侧细条与PC同样式；滚轮浏览目录、点击定位，回看时暂停跟随流式输出。 */
export function HistoryNavigation({ turns, running, before, loading, scrollRef, contentRef, followingRef, onPause, onLatest, onEarlier }: Props) {
  const tasks = useMemo(() => ideHistoryOutline(turns, running), [turns, running]);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [active, setActive] = useState(tasks.at(-1)?.index ?? -1);
  const list = useRef<HTMLOListElement>(null);
  const selected = useRef<{ index: number; top: number } | undefined>(undefined);
  const visible = visibleChatTasks(tasks, query, page);
  const current = tasks.find(task => task.index === active);

  useEffect(() => {
    const viewport = scrollRef.current, content = contentRef.current;
    if (!viewport || !content) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const bounds = viewport.getBoundingClientRect();
      const positions = Array.from(content.querySelectorAll<HTMLElement>('[data-ide-turn]'))
        .map(element => ({ index: Number(element.dataset.ideTurn), top: element.getBoundingClientRect().top }));
      const lastIndex = tasks.at(-1)?.index ?? -1;
      const select = (index: number) => {
        setActive(index);
        const task = tasks.find(item => item.index === index);
        if (task && !query) setPage(Math.floor((task.ordinal - 1) / CHAT_TASK_PAGE_SIZE));
      };
      if (!followingRef.current && selected.current && Math.abs(viewport.scrollTop - selected.current.top) <= 1) {
        select(selected.current.index); return;
      }
      selected.current = undefined;
      select(followingRef.current ? lastIndex : readingChatTask(positions, {
        top: bounds.top, height: bounds.height, lastIndex,
        atEnd: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4,
      }));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    viewport.addEventListener('scroll', schedule, { passive: true });
    viewport.addEventListener(CHAT_SCROLL_LATEST_EVENT, schedule);
    const observer = new ResizeObserver(schedule); observer.observe(content); schedule();
    return () => { viewport.removeEventListener('scroll', schedule); viewport.removeEventListener(CHAT_SCROLL_LATEST_EVENT, schedule);
      observer.disconnect(); cancelAnimationFrame(frame); };
  }, [tasks, scrollRef, contentRef, followingRef, query]);
  useLayoutEffect(() => {
    const selectedItem = list.current?.querySelector<HTMLElement>('[aria-current="location"]');
    const viewport = list.current?.parentElement;
    if (!viewport || !selectedItem) return;
    const bounds = selectedItem.getBoundingClientRect(), area = viewport.getBoundingClientRect();
    if (bounds.top < area.top) viewport.scrollTop -= area.top - bounds.top;
    else if (bounds.bottom > area.bottom) viewport.scrollTop += bounds.bottom - area.bottom;
  }, [active, visible.page, expanded, query]);
  const navigate = (index: number) => {
    const element = contentRef.current?.querySelector<HTMLElement>(`[data-ide-turn="${index}"]`);
    if (!element) return;
    onPause(); setActive(index);
    element.scrollIntoView({ block: 'start', behavior: 'auto' }); element.focus({ preventScroll: true });
    selected.current = { index, top: scrollRef.current?.scrollTop ?? 0 };
  };
  const move = (direction: number) => {
    const position = tasks.findIndex(task => task.index === active);
    const task = tasks[Math.min(tasks.length - 1, Math.max(0, position + direction))];
    if (task) { setPage(Math.floor((task.ordinal - 1) / CHAT_TASK_PAGE_SIZE)); navigate(task.index); }
  };
  if (!tasks.length) return null;
  return <div className="chat-task-nav-slot ide-history-navigation"><nav className={`chat-task-nav${expanded ? ' is-expanded' : ''}`} aria-label="对话任务历史">
    <div className="chat-task-nav-head"><Tooltip label={expanded ? '收起历史导航' : '查找已加载对话'} placement="right"><button type="button" className="chat-task-nav-toggle"
      aria-label={expanded ? '收起任务导航' : '展开任务导航'} aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setQuery(''); }}>
      {expanded ? <X size={15} /> : <Search size={15} />}<span className="chat-task-nav-copy">查找对话</span>
    </button></Tooltip><small className="chat-task-nav-copy">已加载 {tasks.length} 轮</small></div>
    <div className="chat-task-reading"><progress aria-label="任务历史阅读位置" max={tasks.length} value={current?.ordinal || 1} />
      <span className="chat-task-nav-copy">{current?.ordinal || 1} / {tasks.length}</span></div>
    <div className="chat-task-filter"><input aria-label="筛选已加载对话" placeholder="筛选已加载对话…" value={query} maxLength={160}
      onChange={event => { setQuery(event.target.value); setPage(0); }} /></div>
    <div className="chat-task-nav-scroll"><ol className="chat-task-list" ref={list}>
      {visible.items.map(task => <li key={task.index} data-state={task.state}><Tooltip label={`${task.ordinal}. ${task.title}`}
        description={CHAT_TASK_LABELS[task.state]} placement="right" delay={100}><button type="button"
        aria-label={`第${task.ordinal}项：${task.title}，${CHAT_TASK_LABELS[task.state]}`} aria-current={active === task.index ? 'location' : undefined}
        onClick={() => navigate(task.index)}><span className="chat-task-dot" aria-hidden="true">{task.ordinal}</span>
        <span className="chat-task-nav-copy"><span className="chat-task-title">{task.title}</span><small>{CHAT_TASK_LABELS[task.state]}</small></span>
      </button></Tooltip></li>)}
    </ol>{!visible.total && <p className="chat-task-empty">已加载的对话标题中没有匹配。</p>}</div>
    {visible.pages > 1 && <div className="chat-task-pages"><button type="button" aria-label="更早的任务目录" disabled={!visible.page} onClick={() => setPage(visible.page - 1)}>‹</button>
      <small>{visible.page + 1}/{visible.pages}</small><button type="button" aria-label="更晚的任务目录" disabled={visible.page + 1 === visible.pages} onClick={() => setPage(visible.page + 1)}>›</button></div>}
    {before !== null && <Tooltip label={turns.length >= 100 ? '已加载100轮，更早内容可从顶部历史入口查看' : '读取更早的本地历史，不发送模型'} placement="right"><button type="button"
      className="ide-history-earlier" aria-label="加载更早历史" disabled={loading || turns.length >= 100} onClick={onEarlier}>↑<span className="chat-task-nav-copy">更早历史</span></button></Tooltip>}
    <div className="chat-task-nav-actions"><Tooltip label="上一个历史任务" placement="right"><button type="button" aria-label="上一个历史任务" disabled={active === tasks[0].index} onClick={() => move(-1)}><ArrowUp size={14} /></button></Tooltip>
      <Tooltip label="下一个历史任务" placement="right"><button type="button" aria-label="下一个历史任务" disabled={active === tasks.at(-1)?.index} onClick={() => move(1)}><ArrowDown size={14} /></button></Tooltip>
      <Tooltip label="返回最新对话并继续跟随输出" placement="right"><button type="button" aria-label="返回最新对话" onClick={() => { selected.current = undefined; onLatest(); }}><ChevronDown size={14} /><span className="chat-task-nav-copy">最新</span></button></Tooltip></div>
  </nav></div>;
}
