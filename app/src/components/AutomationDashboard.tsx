import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAppDispatch, useAppSnapshot, useToast } from '../store/store';
import { scheduledTaskStore } from '../api/scheduledTaskStore';
import { MAX_SCHEDULED_TASKS, type ScheduledRun, type ScheduledTask } from '../api/scheduledTaskTypes';
import { filterAutomationTasks, latestScheduledRuns, type AutomationFilter } from '../api/scheduledTaskPresentation';
import { SESSION_SCROLL_TO_LATEST_EVENT } from '../api/sessionTasks';
import { AutomationTaskCard } from './AutomationTaskCard';
import { AutomationRunList } from './AutomationRunList';
import { useAutomationActions } from './useAutomationActions';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { Button } from './ui/Button';
import { Select } from './ui/Select';
import '../styles/scheduled-tasks.css';

const Editor = lazy(() => import('./ScheduledTaskEditor').then(module => ({ default: module.ScheduledTaskEditor })));

function AutomationEmpty({ searching, history, onCreate, disabled }: { searching: boolean; history: boolean; onCreate: () => void; disabled: boolean }) {
  return <div className="automation-empty flex min-h-80 flex-col items-center justify-center px-6 py-12 text-center" role="status">
    <span className="mb-6 flex size-24 items-center justify-center rounded-full bg-gradient-to-b from-elevated to-transparent text-muted"><I name={history ? 'i-history' : 'i-clock'} size={36} /></span>
    <h2 className="text-base font-medium text-foreground">{searching ? '没有匹配的任务' : history ? '还没有运行记录' : '把重复的事，交给自动化'}</h2>
    <p className="mb-6 mt-2 max-w-sm text-sm leading-relaxed text-muted">{searching ? '试试其他关键词或筛选条件。' : history ? '任务执行后，结果会保存在独立会话。' : '每天检查代码，每周整理报告，不打断当前工作。'}</p>
    {!searching && !history && <Button variant="primary" disabled={disabled} onClick={onCreate}><I name="i-plus" size={15} />创建第一个任务</Button>}
  </div>;
}

/** 只呈现和管理已有定时任务；调度、授权、预算仍使用原执行底座。 */
export function AutomationDashboard() {
  const state = useSyncExternalStore(scheduledTaskStore.subscribe, scheduledTaskStore.getSnapshot);
  const [editing, setEditing] = useState<ScheduledTask | 'new'>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AutomationFilter>('all');
  const [view, setView] = useState<'tasks' | 'runs'>('tasks');
  const heading = useRef<HTMLHeadingElement>(null);
  const { pending, stoppingId, perform, retry } = useAutomationActions(setEditing);
  const dispatch = useAppDispatch();
  const getSnapshot = useAppSnapshot();
  const toast = useToast();
  const latest = useMemo(() => latestScheduledRuns(state.runs), [state.runs]);
  const tasks = useMemo(() => filterAutomationTasks({ tasks: state.tasks, latest, query, filter }), [state.tasks, latest, query, filter]);
  const normalized = query.trim().toLocaleLowerCase();
  const runs = state.runs.filter(run => [run.taskName, run.summary].join(' ').toLocaleLowerCase().includes(normalized));
  const enabled = state.tasks.filter(task => task.enabled).length;
  const running = state.runs.filter(run => run.status === 'running').length;
  const unavailable = !state.ready || Boolean(state.error) || pending;
  const limitReached = state.tasks.length >= MAX_SCHEDULED_TASKS;
  const firstTaskView = state.ready && !state.error && state.tasks.length === 0 && view === 'tasks' && !normalized && filter === 'all';
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const showResult = (run: ScheduledRun) => {
    const session = getSnapshot().sessions.work.find(item => item.id === run.sessionId);
    if (!session) { toast('结果会话已删除或尚未建立；运行记录仍保留'); return; }
    dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch: { attention: false } } });
    dispatch({ type: 'SET', payload: { sessionId: session.id, sideTab: session.archivedAt ? 'history' : 'sessions', activeFile: 0, chips: null } });
    window.setTimeout(() => window.dispatchEvent(new Event(SESSION_SCROLL_TO_LATEST_EVENT)), 0);
  };
  return <main id="automation-workspace" aria-labelledby="automation-title" aria-busy={!state.ready || pending}
    className="automation-dashboard min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-canvas text-foreground">
    <div className="mx-auto w-full max-w-6xl px-8 py-9 [@media(min-width:1400px)]:px-12 [@media(min-width:1400px)]:py-12">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-5">
        <div className="min-w-0">
          <h1 id="automation-title" ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">自动化</h1>
          <p className="mt-2 text-sm text-muted">让 Agent 按时行动，专注眼前的工作。</p>
        </div>
        {!firstTaskView && <Tooltip label={limitReached ? '最多保存 50 个定时任务' : '新建定时任务'} placement="bottom">
          <Button variant="primary" aria-label="新建定时任务" disabled={unavailable || limitReached} onClick={() => setEditing('new')} className="!px-4 !py-2.5"><I name="i-plus" size={16} />新建任务</Button>
        </Tooltip>}
      </header>
      <div className="automation-view-row mb-5 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="自动化视图" className="automation-view-tabs flex gap-1 rounded-xl bg-card p-1 shadow-soft">
          {(['tasks', 'runs'] as const).map(kind => <button key={kind} type="button" aria-pressed={view === kind} onClick={() => setView(kind)}
            className={'flex items-center gap-2 rounded-lg border-0 px-4 py-2 text-sm transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-primary '
              + (view === kind ? 'bg-elevated font-medium text-foreground' : 'bg-transparent text-muted hover:text-foreground')}>
            <I name={kind === 'tasks' ? 'i-calendar' : 'i-history'} size={15} />{kind === 'tasks' ? '全部任务' : '运行记录'}<span className="text-xs tabular-nums text-muted">{kind === 'tasks' ? state.tasks.length : state.runs.length}</span>
          </button>)}
        </div>
        <span className="flex items-center gap-4 text-xs text-muted"><span>{enabled} 个已启用</span>{running > 0 && <span className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse" />{running} 个执行中</span>}</span>
      </div>
      <div className="automation-search-row mb-6 flex flex-wrap items-center gap-3">
        <div className="automation-search-field flex min-w-48 flex-1 items-center gap-2 rounded-xl bg-input px-3 py-2 text-muted ring-1 ring-transparent transition-shadow duration-200 focus-within:ring-[var(--focus-ring)]">
          <I name="i-search" size={15} /><input type="search" aria-label={view === 'tasks' ? '搜索自动化任务' : '搜索运行记录'} placeholder={view === 'tasks' ? '搜索任务、项目或模型' : '搜索运行记录'} value={query} onChange={event => setQuery(event.target.value)}
            className="min-w-0 flex-1 border-0 bg-transparent py-1 text-sm text-foreground outline-none placeholder:text-muted" />
          {query && <button type="button" aria-label="清除任务搜索" onClick={() => setQuery('')} className="automation-search-clear flex size-6 items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-selection"><I name="i-x" size={13} /></button>}
        </div>
        {view === 'tasks' && <Select aria-label="任务状态" value={filter} onChange={event => setFilter(event.target.value as AutomationFilter)} className="!min-w-32 !border-transparent !bg-input !text-sm">
          <option value="all">全部状态</option><option value="enabled">已启用</option><option value="paused">已暂停</option><option value="failed">需处理</option>
        </Select>}
      </div>
      {state.error && <div role="alert" className="automation-storage-error mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] px-5 py-4 text-sm text-[var(--danger)]"><span>{state.error}</span><Button variant="secondary" disabled={pending} onClick={retry}><I name="i-refresh" size={14} />重新读取</Button></div>}
      {!state.ready && <div role="status" className="automation-loading grid gap-4 py-5"><span className="text-sm text-muted">正在读取定时任务…</span>{[0, 1, 2].map(item => <div key={item} className="h-44 rounded-2xl bg-card motion-safe:animate-pulse" />)}</div>}
      {state.ready && (view === 'tasks' ? <div className="grid gap-4">{tasks.map(task => <AutomationTaskCard key={task.id} task={task} latest={latest.get(task.id)} busy={unavailable}
        stopping={stoppingId === task.id && latest.get(task.id)?.status === 'running'} onAction={perform} />)}</div> : <AutomationRunList runs={runs} onShowResult={showResult} />)}
      {state.ready && !state.error && !(view === 'tasks' ? tasks : runs).length && <AutomationEmpty searching={Boolean(normalized) || view === 'tasks' && filter !== 'all'} history={view === 'runs'} onCreate={() => setEditing('new')} disabled={unavailable || limitReached} />}
      <footer className="mt-8 flex flex-wrap items-center gap-3 text-xs text-muted">
        <Tooltip label="本地调度" description="需保持 CodeGhost 运行或托盘驻留；睡眠、退出时不执行，错过不补跑。结果保存在独立会话，预算与权限沿用已确认设置。" placement="top"><span className="inline-flex items-center gap-1.5"><I name="i-info" size={13} />本地调度</span></Tooltip>
        {view === 'runs' && state.omittedRuns > 0 && <span>仅保留最近 100 条索引，已省略 {state.omittedRuns} 条；原结果会话不受影响。</span>}
      </footer>
    </div>
    {editing && <Suspense fallback={<p role="status" className="px-8 text-sm text-muted">正在打开任务编辑…</p>}><Editor task={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} /></Suspense>}
  </main>;
}
