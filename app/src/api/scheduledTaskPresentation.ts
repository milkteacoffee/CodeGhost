import type { ScheduledRun, ScheduledTask } from './scheduledTaskTypes';

export type AutomationStatus = 'running' | 'scheduled' | 'paused' | 'failed' | 'completed';
export type AutomationFilter = 'all' | 'enabled' | 'paused' | 'failed';
export const AUTOMATION_STATUS_LABELS: Record<AutomationStatus, string> = {
  running: '执行中', scheduled: '待执行', paused: '已暂停', failed: '需处理', completed: '已完成',
};
export const SCHEDULED_RUN_LABELS: Record<ScheduledRun['status'], string> = {
  running: '执行中', succeeded: '已完成', failed: '执行失败', cancelled: '已停止', skipped: '已跳过', interrupted: '意外中断',
};

/** 优先显示真实运行状态；重新授权启用后不沿用旧运行的失败灯。 */
export function automationTaskStatus(task: ScheduledTask, latest?: ScheduledRun): AutomationStatus {
  if (latest?.status === 'running') return 'running';
  if (task.enabled) return 'scheduled';
  if (latest?.status === 'failed' || latest?.status === 'interrupted') return 'failed';
  if (task.schedule.kind === 'once' && latest?.status === 'succeeded' && task.nextRunAt === null) return 'completed';
  return 'paused';
}

export function latestScheduledRuns(runs: readonly ScheduledRun[]): Map<string, ScheduledRun> {
  const latest = new Map<string, ScheduledRun>();
  for (const run of runs) {
    const previous = latest.get(run.taskId);
    if (!previous || run.status === 'running' || previous.status !== 'running' && run.startedAt > previous.startedAt) {
      latest.set(run.taskId, run);
    }
  }
  return latest;
}

export function filterAutomationTasks(input: {
  tasks: readonly ScheduledTask[]; latest: ReadonlyMap<string, ScheduledRun>; query: string; filter: AutomationFilter;
}): ScheduledTask[] {
  const query = input.query.trim().toLocaleLowerCase();
  return input.tasks.filter(task => {
    const status = automationTaskStatus(task, input.latest.get(task.id));
    const matchesFilter = input.filter === 'all' || input.filter === 'enabled' && task.enabled
      || input.filter === 'paused' && status === 'paused' || input.filter === 'failed' && status === 'failed';
    return matchesFilter && [task.name, task.prompt, task.workspace, task.model].join(' ').toLocaleLowerCase().includes(query);
  });
}

export function automationDateLabel(at: number): string {
  return new Date(at).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}
