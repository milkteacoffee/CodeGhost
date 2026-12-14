export type TaskSchedule =
  | { kind: 'once'; at: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; weekday: number };

export interface ScheduledTaskDraft {
  name: string;
  prompt: string;
  workspace: string;
  providerId: string;
  model: string;
  schedule: TaskSchedule;
  allowWrite: boolean;
  budget: number;
  timeoutMinutes: number;
}
export interface ScheduledTask extends ScheduledTaskDraft {
  id: string;
  enabled: boolean;
  timeZone: string;
  nextRunAt: number | null;
  updatedAt: number;
}
export type ScheduledRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped' | 'interrupted';
export interface ScheduledRun {
  id: string;
  taskId: string;
  taskName: string;
  scheduledAt: number;
  startedAt: number;
  finishedAt?: number;
  status: ScheduledRunStatus;
  sessionId?: string;
  summary: string;
}
export interface ScheduledTaskData {
  version: 1;
  tasks: ScheduledTask[];
  runs: ScheduledRun[];
  omittedRuns: number;
}
export const SCHEDULED_TASK_KEY = 'codeghost.scheduled-tasks.v1';
export const MAX_SCHEDULED_TASKS = 50;
export const MAX_SCHEDULED_RUNS = 100;
export const SCHEDULE_GRACE_MS = 60_000;
export const localTaskTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const emptyScheduledTaskData = (): ScheduledTaskData => ({ version: 1, tasks: [], runs: [], omittedRuns: 0 });

export function validateScheduledTaskDraft(draft: ScheduledTaskDraft): void {
  for (const [key, maximum] of [['name', 80], ['prompt', 12000], ['workspace', 2000],
    ['providerId', 200], ['model', 300]] as const) {
    if (typeof draft[key] !== 'string' || !draft[key].trim() || draft[key].length > maximum) {
      throw new Error('请填写任务名称、指令、项目目录和模型，并检查长度');
    }
  }
  if (!/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(draft.workspace)
    || draft.workspace.includes('\0')) { throw new Error('请选择本机项目文件夹的绝对路径'); }
  if (typeof draft.allowWrite !== 'boolean' || !Number.isFinite(draft.budget) || draft.budget <= 0
    || draft.budget > 10000 || !Number.isInteger(draft.timeoutMinutes)
    || draft.timeoutMinutes < 1 || draft.timeoutMinutes > 60) { throw new Error('每次预算须大于 0，最长运行 1–60 分钟'); }
  const schedule = draft.schedule;
  if (!schedule || !['once', 'daily', 'weekly'].includes(schedule.kind)) { throw new Error('定时规则无效'); }
  if (schedule.kind === 'once') {
    if (!Number.isSafeInteger(schedule.at) || schedule.at <= 0
      || !Number.isFinite(new Date(schedule.at).getTime())) { throw new Error('执行日期无效'); }
    return;
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) { throw new Error('请选择有效的执行时间'); }
  if (schedule.kind === 'weekly' && (!Number.isInteger(schedule.weekday)
    || schedule.weekday < 0 || schedule.weekday > 6)) { throw new Error('请选择星期'); }
}

export function nextScheduledTime(schedule: TaskSchedule, after: number): number | null {
  if (schedule.kind === 'once') { return schedule.at > after ? schedule.at : null; }
  const [hour, minute] = schedule.time.split(':').map(Number);
  const base = new Date(after);
  for (let offset = 0; offset <= 8; offset++) {
    const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hour, minute);
    if (schedule.kind === 'weekly' && candidate.getDay() !== schedule.weekday) { continue; }
    if (candidate.getTime() > after) { return candidate.getTime(); }
  }
  throw new Error('无法计算下一次执行时间');
}

export function scheduledTimeLabel(schedule: TaskSchedule): string {
  if (schedule.kind === 'once') { return new Date(schedule.at).toLocaleString(); }
  return schedule.kind === 'daily' ? '每天 ' + schedule.time
    : '每周' + ['日', '一', '二', '三', '四', '五', '六'][schedule.weekday] + ' ' + schedule.time;
}

export function parseScheduledTaskData(raw: string | null): ScheduledTaskData {
  if (raw === null) { return emptyScheduledTaskData(); }
  const data: ScheduledTaskData = JSON.parse(raw);
  if (!data || data.version !== 1 || !Array.isArray(data.tasks) || !Array.isArray(data.runs)
    || data.tasks.length > MAX_SCHEDULED_TASKS || data.runs.length > MAX_SCHEDULED_RUNS
    || !Number.isSafeInteger(data.omittedRuns) || data.omittedRuns < 0) { throw new Error('定时任务记录损坏，原数据保留'); }
  const ids = new Set<string>();
  for (const task of data.tasks) {
    validateScheduledTaskDraft(task);
    if (!validId(task.id) || ids.has(task.id) || typeof task.enabled !== 'boolean'
      || typeof task.timeZone !== 'string' || !task.timeZone || task.timeZone.length > 100
      || !Number.isSafeInteger(task.updatedAt) || (task.nextRunAt !== null && !Number.isSafeInteger(task.nextRunAt))
      || (task.enabled && task.nextRunAt === null)) { throw new Error('定时任务状态无效，原数据保留'); }
    ids.add(task.id);
  }
  ids.clear();
  for (const run of data.runs) {
    if (!validId(run.id) || ids.has(run.id) || !validId(run.taskId) || typeof run.taskName !== 'string'
      || run.taskName.length > 80
      || !['running', 'succeeded', 'failed', 'cancelled', 'skipped', 'interrupted'].includes(run.status)
      || !Number.isSafeInteger(run.startedAt) || !Number.isSafeInteger(run.scheduledAt)
      || (run.finishedAt !== undefined && !Number.isSafeInteger(run.finishedAt))
      || (run.sessionId !== undefined && !validId(run.sessionId)) || typeof run.summary !== 'string'
      || run.summary.length > 600) { throw new Error('定时运行记录无效，原数据保留'); }
    ids.add(run.id);
  }
  return data;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(value);
}

export function appendScheduledRun(data: ScheduledTaskData, run: ScheduledRun): void {
  data.runs.unshift(run);
  const overflow = Math.max(0, data.runs.length - MAX_SCHEDULED_RUNS);
  if (!overflow) { return; }
  for (let index = data.runs.length - 1; index >= 0 && data.runs.length > MAX_SCHEDULED_RUNS; index--) {
    if (data.runs[index].status !== 'running') { data.runs.splice(index, 1); data.omittedRuns++; }
  }
}
