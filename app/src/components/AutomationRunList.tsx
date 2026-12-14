import type { ScheduledRun } from '../api/scheduledTaskTypes';
import { automationDateLabel, SCHEDULED_RUN_LABELS, type AutomationStatus } from '../api/scheduledTaskPresentation';
import { AutomationStatusDot } from './AutomationTaskCard';
import { Button } from './ui/Button';
import { I } from './Icons';

const RUN_STATUS: Record<ScheduledRun['status'], AutomationStatus> = {
  running: 'running', succeeded: 'completed', failed: 'failed', cancelled: 'paused', skipped: 'paused', interrupted: 'failed',
};

export function AutomationRunList({ runs, onShowResult }: { runs: readonly ScheduledRun[]; onShowResult: (run: ScheduledRun) => void }) {
  return <div className="grid gap-3" aria-label="自动化运行记录">{runs.map(run => <article key={run.id}
    className="automation-run min-w-0 rounded-xl bg-card px-6 py-5 shadow-soft ring-1 ring-line">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <h2 className="min-w-0 truncate text-sm font-medium text-foreground" title={run.taskName}>{run.taskName}</h2>
      <span className="flex items-center gap-2 text-xs text-[var(--ink-2)]"><AutomationStatusDot status={RUN_STATUS[run.status]} />{SCHEDULED_RUN_LABELS[run.status]}</span>
    </div>
    <p className="mb-3 mt-2 break-words text-sm leading-relaxed text-[var(--ink-2)]">{run.summary || '正在准备执行…'}</p>
    <div className="flex items-center justify-between gap-4 text-xs text-muted">
      <time dateTime={new Date(run.startedAt).toISOString()}>{automationDateLabel(run.startedAt)}</time>
      {run.sessionId && <Button variant="ghost" onClick={() => onShowResult(run)} className="!text-xs">查看结果<I name="i-chev-r" size={13} /></Button>}
    </div>
  </article>)}</div>;
}
