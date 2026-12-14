import type { ScheduledRun, ScheduledTask } from '../api/scheduledTaskTypes';
import { scheduledTimeLabel } from '../api/scheduledTaskTypes';
import { AUTOMATION_STATUS_LABELS, automationDateLabel, automationTaskStatus, type AutomationStatus } from '../api/scheduledTaskPresentation';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { Button } from './ui/Button';

export type AutomationTaskAction = 'run' | 'stop' | 'pause' | 'edit' | 'delete';
const DOT_STYLES: Record<AutomationStatus, string> = {
  running: 'bg-emerald-500 shadow-[0_0_10px_rgb(16_185_129_/_0.4)] motion-safe:animate-pulse',
  scheduled: 'bg-[var(--accent-solid)] shadow-[0_0_8px_var(--focus-ring)]',
  paused: 'bg-zinc-500', failed: 'bg-red-500 shadow-[0_0_8px_rgb(239_68_68_/_0.2)]', completed: 'bg-emerald-500',
};

export function AutomationStatusDot({ status }: { status: AutomationStatus }) {
  return <span aria-hidden="true" className={'inline-block size-1.5 shrink-0 rounded-full ' + DOT_STYLES[status]} />;
}

function TaskAction({ label, icon, disabled, danger, onClick }: {
  label: string; icon: string; disabled: boolean; danger?: boolean; onClick: () => void;
}) {
  return <Tooltip label={label} placement="top"><Button variant="ghost" aria-label={label} disabled={disabled} onClick={onClick}
    className={'automation-icon-button size-9 shrink-0 !px-0 ' + (danger ? '!text-[var(--danger)]' : '!text-muted hover:!text-foreground')}>
    <I name={icon} size={16} />
  </Button></Tooltip>;
}

export function AutomationTaskCard({ task, latest, busy, stopping, onAction }: {
  task: ScheduledTask; latest?: ScheduledRun; busy: boolean; stopping: boolean;
  onAction: (task: ScheduledTask, action: AutomationTaskAction) => void;
}) {
  const status = automationTaskStatus(task, latest);
  const running = status === 'running';
  const workspaceName = task.workspace.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || task.workspace;
  return <article className="automation-task-card min-w-0 rounded-2xl bg-card p-6 shadow-soft ring-1 ring-line transition-shadow duration-200 hover:shadow-composer" aria-label={task.name}>
    <div className="flex min-w-0 items-start justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3"><span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-elevated text-muted"><I name="i-clock" size={19} /></span>
        <h2 className="truncate text-base font-semibold text-foreground" title={task.name}>{task.name}</h2>
      </div>
      <span className="automation-status flex shrink-0 items-center gap-2 rounded-full bg-elevated px-2.5 py-1 text-xs text-foreground" role="status">
        <AutomationStatusDot status={status} />{stopping && running ? '正在停止' : AUTOMATION_STATUS_LABELS[status]}
      </span>
    </div>
    <p className="my-4 line-clamp-2 min-h-11 break-words text-sm leading-relaxed text-[var(--ink-2)]" title={task.prompt}>{task.prompt}</p>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[var(--ink-2)]">
      <span className="flex items-center gap-1.5"><I name="i-calendar" size={14} />{scheduledTimeLabel(task.schedule)}</span>
      <span className="tabular-nums">{task.enabled && task.nextRunAt ? <>下次 <time dateTime={new Date(task.nextRunAt).toISOString()} title={new Date(task.nextRunAt).toLocaleString()}>{automationDateLabel(task.nextRunAt)}</time></> : status === 'completed' ? '本次计划已完成' : '计划已暂停'}</span>
    </div>
    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
        <span className="flex min-w-0 max-w-full items-center gap-1.5" title={task.workspace}><I name="i-folder" size={13} /><span className="truncate">{workspaceName}</span></span>
        <span className="max-w-full truncate" title={task.model}>{task.model}</span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label={'操作：' + task.name}>
        <TaskAction label={running ? stopping ? '正在停止本次执行' : '停止本次' : '立即运行'} icon={running ? 'i-stop' : 'i-play'} disabled={busy || stopping} onClick={() => onAction(task, running ? 'stop' : 'run')} />
        {task.enabled && <TaskAction label="暂停计划" icon="i-pause" disabled={busy} onClick={() => onAction(task, 'pause')} />}
        <TaskAction label={task.enabled ? '编辑' : '编辑 / 启用'} icon="i-edit" disabled={busy || running} onClick={() => onAction(task, 'edit')} />
        <TaskAction label="删除" icon="i-trash" disabled={busy || running} danger onClick={() => onAction(task, 'delete')} />
      </div>
    </div>
  </article>;
}
