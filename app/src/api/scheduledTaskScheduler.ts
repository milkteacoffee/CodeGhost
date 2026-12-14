import { ScheduledTaskStore } from './scheduledTaskStore';
import { backgroundWork } from './backgroundWork';
import { recordExecutionLog } from './executionLog';
import { appendScheduledRun, localTaskTimeZone, nextScheduledTime, SCHEDULE_GRACE_MS,
  type ScheduledTask, type ScheduledRun, type ScheduledRunStatus } from './scheduledTaskTypes';

export interface ScheduledExecutionResult {
  success: boolean;
  summary: string;
  stopUnconfirmed?: boolean;
}
export interface ScheduledTaskExecutor {
  execute: (task: ScheduledTask, run: ScheduledRun, signal: AbortSignal) => Promise<ScheduledExecutionResult>;
  busy: () => boolean;
  now?: () => number;
  timeZone?: () => string;
}

export class ScheduledTaskScheduler {
  private active?: { taskId: string; controller: AbortController; timeout: boolean };
  private checking = false;
  private initialized = false;
  private readonly now: () => number;
  private readonly timeZone: () => string;
  readonly store: ScheduledTaskStore;
  private readonly executor: ScheduledTaskExecutor;
  constructor(store: ScheduledTaskStore, executor: ScheduledTaskExecutor) {
    this.store = store;
    this.executor = executor;
    this.now = executor.now ?? Date.now;
    this.timeZone = executor.timeZone ?? localTaskTimeZone;
  }
  async initialize(): Promise<void> {
    await this.store.recover(this.now());
    this.initialized = true;
  }
  async retry(): Promise<void> {
    if (this.active || this.checking) { await this.store.refresh(); return; }
    await this.initialize();
  }
  stop(taskId: string): void {
    if (this.active?.taskId === taskId) { this.active.controller.abort(); }
  }
  async tick(): Promise<void> {
    if (!this.initialized || this.checking || this.store.getSnapshot().error) { return; }
    this.checking = true;
    try {
      await this.store.refresh();
      if (this.store.getSnapshot().error) { return; }
      const now = this.now();
      const due = this.store.getSnapshot().tasks.filter(task => task.enabled && task.nextRunAt! <= now)
        .sort((left, right) => left.nextRunAt! - right.nextRunAt!);
      for (const task of due) {
        if (task.timeZone !== this.timeZone()) {
          await this.skip(task.id, '系统时区已改变，任务已暂停；请编辑确认新的执行时间。', true);
        } else if (now - task.nextRunAt! > SCHEDULE_GRACE_MS) {
          await this.skip(task.id, '错过执行时间或应用忙碌超过 1 分钟，本次跳过，不积压补跑。');
        } else if (!this.active && !this.executor.busy()) {
          await this.start(task.id, false);
        }
      }
    } finally { this.checking = false; }
  }
  async runNow(taskId: string): Promise<void> {
    if (!this.initialized || this.store.getSnapshot().error) { throw new Error('定时任务尚未就绪，请重试读取'); }
    if (this.active || this.executor.busy()) { throw new Error('请等待当前对话或定时任务完成后再运行'); }
    await this.start(taskId, true);
  }
  private async skip(taskId: string, summary: string, pause = false): Promise<void> {
    const now = this.now();
    await this.store.change(data => {
      const task = data.tasks.find(item => item.id === taskId);
      if (!task?.enabled || task.nextRunAt! > now) { return; }
      appendScheduledRun(data, { id: crypto.randomUUID(), taskId, taskName: task.name,
        scheduledAt: task.nextRunAt!, startedAt: now, finishedAt: now, status: 'skipped', summary });
      task.nextRunAt = nextScheduledTime(task.schedule, now);
      task.enabled = !pause && task.nextRunAt !== null;
    });
  }
  private async start(taskId: string, manual: boolean): Promise<void> {
    if (this.active) { return; }
    const active = { taskId, controller: new AbortController(), timeout: false };
    const finish = backgroundWork.begin({ kind: 'scheduled', title: '准备定时任务', workspacePath: '' }, () => active.controller.abort());
    this.active = active;
    try {
      const claimed = await this.store.change(data => {
        const task = data.tasks.find(item => item.id === taskId);
        if (!task || (!manual && (!task.enabled || task.nextRunAt! > this.now()))) { return undefined; }
        if (task.timeZone !== this.timeZone()) { throw new Error('时区已改变，请编辑并确认时间'); }
        if (data.runs.some(run => run.status === 'running')) { throw new Error('已有定时任务运行，请先检查其结果'); }
        const run: ScheduledRun = { id: crypto.randomUUID(), taskId, taskName: task.name,
          scheduledAt: manual ? this.now() : task.nextRunAt!, startedAt: this.now(), status: 'running',
          sessionId: 'scheduled-' + crypto.randomUUID(), summary: manual ? '手动执行中' : '定时执行中' };
        if (!manual) {
          task.nextRunAt = nextScheduledTime(task.schedule, this.now());
          task.enabled = task.nextRunAt !== null;
        }
        appendScheduledRun(data, run);
        return { task: structuredClone(task), run: structuredClone(run) };
      });
      if (claimed) {
        finish.update({ title: claimed.task.name, workspacePath: claimed.task.workspace, sessionId: claimed.run.sessionId });
        void this.execute(claimed.task, claimed.run, active).finally(finish);
      }
      else { this.active = undefined; finish(); }
    } catch (error) { this.active = undefined; finish(); throw error; }
  }
  private async execute(task: ScheduledTask, run: ScheduledRun,
    active: NonNullable<ScheduledTaskScheduler['active']>): Promise<void> {
    const timer = setTimeout(() => { active.timeout = true; active.controller.abort(); }, task.timeoutMinutes * 60_000);
    let result: ScheduledExecutionResult;
    try { result = await this.executor.execute(task, run, active.controller.signal); }
    catch { result = { success: false, summary: '任务执行失败；请查看结果会话或执行日志，不会自动重试。' }; }
    finally { clearTimeout(timer); }
    const aborted = active.controller.signal.aborted;
    const status: ScheduledRunStatus = result.stopUnconfirmed ? 'failed' : active.timeout ? 'failed'
      : aborted ? 'cancelled' : result.success ? 'succeeded' : 'failed';
    const summary = result.stopUnconfirmed ? '停止未确认，请检查结果会话及残留进程；定时任务已暂停。'
      : active.timeout ? '超过最长运行时间，已请求停止。' : aborted ? '用户已停止本次执行。' : result.summary;
    try {
      await this.store.change(data => {
        const saved = data.runs.find(item => item.id === run.id && item.status === 'running');
        if (!saved) { throw new Error('运行登记丢失，无法确认结果已保存'); }
        Object.assign(saved, { status, summary: summary.slice(0, 600), finishedAt: this.now() });
        const savedTask = data.tasks.find(item => item.id === task.id);
        if (status !== 'succeeded' && savedTask) { savedTask.enabled = false; }
      });
    } catch {
      recordExecutionLog({ category: 'task', operation: 'task', phase: 'failure', errorCode: 'storage' });
    }
    finally { if (this.active === active) { this.active = undefined; } }
  }
}
