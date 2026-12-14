import { compareExchangePersistentItem, readPersistentItem } from './persistentKv';
import { appendScheduledRun, emptyScheduledTaskData, localTaskTimeZone, MAX_SCHEDULED_TASKS,
  nextScheduledTime, parseScheduledTaskData, SCHEDULED_TASK_KEY, validateScheduledTaskDraft,
  type ScheduledTaskData, type ScheduledTaskDraft } from './scheduledTaskTypes';
import { containsPastedCredential } from './pasteConfig/chatGuard';

interface TaskStorage {
  read: () => Promise<string | null>;
  exchange: (expected: string | null, value: string) => Promise<{ swapped: boolean }>;
}
export interface ScheduledTaskSnapshot extends ScheduledTaskData { ready: boolean; error: string }

export class ScheduledTaskStore {
  private snapshot: ScheduledTaskSnapshot = { ...emptyScheduledTaskData(), ready: false, error: '' };
  private listeners = new Set<() => void>();
  private pending: Promise<unknown> = Promise.resolve();
  private readonly storage: TaskStorage;
  constructor(storage: TaskStorage = {
    read: () => readPersistentItem(SCHEDULED_TASK_KEY),
    exchange: (expected, value) => compareExchangePersistentItem(SCHEDULED_TASK_KEY, expected, value),
  }) { this.storage = storage; }
  getSnapshot = (): ScheduledTaskSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(data: ScheduledTaskData, error = ''): void {
    this.snapshot = { ...data, ready: true, error };
    for (const listener of this.listeners) { listener(); }
  }
  async refresh(): Promise<void> {
    try { this.publish(parseScheduledTaskData(await this.storage.read())); }
    catch { this.publish(this.snapshot, '定时任务存储不可用或记录损坏；未执行任务，原数据保留。'); }
  }
  change<T>(update: (data: ScheduledTaskData) => T): Promise<T> {
    const operation = this.pending.then(async () => {
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          const raw = await this.storage.read();
          const data = parseScheduledTaskData(raw);
          const result = update(data);
          const next = JSON.stringify(data);
          if (next === raw || (await this.storage.exchange(raw, next)).swapped) { this.publish(data); return result; }
        }
        throw new Error('定时任务被同时修改，请重试');
      } catch (error) {
        this.publish(this.snapshot, '定时任务变更未保存；调度已暂停，请检查后重试。');
        throw error;
      }
    });
    this.pending = operation.catch(() => undefined);
    return operation;
  }
  save(draft: ScheduledTaskDraft, id?: string): Promise<string> {
    validateScheduledTaskDraft(draft);
    if (containsPastedCredential(draft.prompt) || containsPastedCredential(draft.name)) {
      return Promise.reject(new Error('请勿在任务名称或指令中保存密钥'));
    }
    const now = Date.now();
    const nextRunAt = nextScheduledTime(draft.schedule, now);
    if (nextRunAt === null) { return Promise.reject(new Error('执行时间须晚于当前时间')); }
    const taskId = id || crypto.randomUUID();
    return this.change(data => {
      if (id && !data.tasks.some(task => task.id === id)) { throw new Error('任务已删除，请重新打开'); }
      if (data.runs.some(run => run.taskId === taskId && run.status === 'running')) {
        throw new Error('请先停止正在执行的任务再编辑');
      }
      if (!id && data.tasks.length >= MAX_SCHEDULED_TASKS) { throw new Error('最多保存 50 个定时任务'); }
      data.tasks = data.tasks.filter(task => task.id !== taskId);
      data.tasks.unshift({ ...structuredClone(draft), id: taskId, enabled: true, nextRunAt,
        timeZone: localTaskTimeZone(), updatedAt: now });
      return taskId;
    });
  }
  pause(id: string): Promise<void> {
    return this.change(data => {
      const task = data.tasks.find(item => item.id === id);
      if (task) { task.enabled = false; task.updatedAt = Date.now(); }
    });
  }
  remove(id: string): Promise<void> {
    return this.change(data => {
      if (data.runs.some(run => run.taskId === id && run.status === 'running')) { throw new Error('请先停止任务再删除'); }
      data.tasks = data.tasks.filter(task => task.id !== id);
    });
  }
  recover(now: number): Promise<void> {
    return this.change(data => {
      for (const run of data.runs.filter(item => item.status === 'running')) {
        run.status = 'interrupted'; run.finishedAt = now;
        run.summary = '应用上次退出时执行未结束，请检查结果及遗留进程；不会自动重跑。';
        const task = data.tasks.find(item => item.id === run.taskId);
        if (task) { task.enabled = false; }
      }
      for (const task of data.tasks.filter(item => item.enabled && item.nextRunAt! <= now)) {
        appendScheduledRun(data, { id: crypto.randomUUID(), taskId: task.id, taskName: task.name,
          scheduledAt: task.nextRunAt!, startedAt: now, finishedAt: now, status: 'skipped',
          summary: '应用未运行时错过的计划不补跑。' });
        task.nextRunAt = nextScheduledTime(task.schedule, now);
        task.enabled = task.nextRunAt !== null;
      }
    });
  }
}

export const scheduledTaskStore = new ScheduledTaskStore();
