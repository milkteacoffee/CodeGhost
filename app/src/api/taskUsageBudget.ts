import type { WishRun } from './wish';
import { getPricing } from './providerConfig';
import { priceTokenUsage } from './modelPricing';
import { abortable } from './requestDeadline';
import { TaskBudgetAdmission } from './taskBudgetAdmission';
import { parseUsageBudget, USAGE_BUDGET_KEY } from './usageBudget';
import { persistentStorage } from './persistentKv';
import type { RequestObservation } from './requestObservation';
import type { SharedTaskBudget } from './usageReservations';

export interface TaskBudgetNotice { spent: number; limit: number; unpriced: number; increment: number; requested?: number }
export type TaskBudgetDecision = (notice: TaskBudgetNotice) => Promise<boolean>;
interface PendingTaskBudgetApproval {
  promise: Promise<void>;
  controller: AbortController;
  waiters: number;
  start?: () => void;
}
export class TaskBudgetPaused extends Error {
  constructor() { super('单任务成本已达上限，任务已停止；已执行的操作保留。'); this.name = 'TaskBudgetPaused'; }
}
/** 每次顶层运行独立创建；子任务与各模型阶段共享对象，不借用会话累计金额。 */
export class TaskUsageBudget {
  private identity: string;
  get id(): string { return this.identity; }
  private bound = false;
  private readonly admission = new TaskBudgetAdmission();
  private spent = 0;
  private unpriced = 0;
  private ceiling: number | undefined;
  private pending?: PendingTaskBudgetApproval;
  private zeroPending?: Promise<void>;
  private refused = false;
  readonly wish?: WishRun;
  private readonly step: number | undefined;
  private readonly decide?: TaskBudgetDecision;
  constructor(step: number | undefined, decide?: TaskBudgetDecision, id: string = crypto.randomUUID(), wish?: WishRun) {
    this.wish = wish;
    if (!id || id.length > 256) throw new Error('共享任务标识无效');
    this.identity = id;
    this.step = step;
    this.decide = decide;
    this.ceiling = parseUsageBudget(JSON.stringify({ task: step })).task;
  }
  snapshot(): TaskBudgetNotice | undefined {
    return this.ceiling === undefined ? undefined
      : { spent: this.spent, limit: this.ceiling, unpriced: this.unpriced, increment: this.step ?? 0 };
  }
  reservationContext(): SharedTaskBudget { return { id: this.id, limit: this.step === 0 ? undefined : this.ceiling }; }
  bindContinuation(id?: string): void {
    if (!id || id === this.id) return;
    if (this.bound || this.spent > 0 || this.unpriced > 0 || this.pending) throw new Error('已经开始的任务不能更换共享预算身份');
    if (id.length > 256) throw new Error('共享任务标识无效');
    this.identity = id; this.bound = true;
  }
  async extendReservation(occupied: number, requested: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.refused || this.ceiling === undefined || this.step === 0 || !this.decide) throw new TaskBudgetPaused();
    const increment = Math.max(this.step ?? 0, occupied + requested - this.ceiling);
    const approved = await abortable(this.decide({ ...this.snapshot()!, spent: occupied, increment, requested }), signal);
    signal?.throwIfAborted();
    if (!approved) { this.refused = true; throw new TaskBudgetPaused(); }
    this.spent = Math.max(this.spent, occupied);
    this.ceiling += increment;
  }
  observe(event: RequestObservation): void {
    if (event.outcome !== 'success') return;
    const pricing = event.budgetPricing ?? getPricing(event.providerId, event.model);
    const cost = event.usage ? priceTokenUsage(event.usage, pricing).cost : undefined;
    if (cost === undefined) { this.unpriced++; return; }
    this.spent += cost;
  }
  async beforeRequest(signal?: AbortSignal): Promise<void> {
    this.bound = true;
    signal?.throwIfAborted();
    this.wish?.check();
    if (this.refused) throw new TaskBudgetPaused();
    if (this.step === 0) {
      await this.beforeZeroRequest(signal);
      return;
    }
    if (this.ceiling === undefined || this.spent < this.ceiling) return;
    await this.waitForContinuation(this.pending ?? this.createContinuation(), signal);
  }
  async beginRequest(signal?: AbortSignal): Promise<() => void> {
    await this.beforeRequest(signal);
    if (this.ceiling === undefined && !this.wish) { return () => {}; }
    const release = await this.admission.acquire(signal);
    try {
      signal?.throwIfAborted();
      if (this.step !== 0) { await this.beforeRequest(signal); }
      signal?.throwIfAborted();
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }
  private createContinuation(): PendingTaskBudgetApproval {
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<void>((accept, refuse) => { resolve = accept; reject = refuse; });
    const pending: PendingTaskBudgetApproval = {
      promise, controller: new AbortController(), waiters: 0,
      start: () => {
        void this.decideContinuation(pending.controller.signal).then(
          () => {
            if (this.pending === pending) { this.pending = undefined; }
            resolve();
          },
          error => {
            if (this.pending === pending) { this.pending = undefined; }
            reject(error);
          },
        );
      },
    };
    this.pending = pending;
    return pending;
  }
  private async waitForContinuation(pending: PendingTaskBudgetApproval, signal?: AbortSignal): Promise<void> {
    pending.waiters += 1;
    let active = true;
    const leave = () => {
      if (!active) { return; }
      active = false;
      pending.waiters -= 1;
      signal?.removeEventListener('abort', leave);
      if (pending.waiters === 0 && this.pending === pending) {
        this.pending = undefined;
        pending.controller.abort();
      }
    };
    signal?.addEventListener('abort', leave, { once: true });
    if (signal?.aborted) { leave(); }
    try {
      const start = pending.start;
      pending.start = undefined;
      start?.();
      await abortable(pending.promise, signal);
    }
    finally { leave(); }
  }
  private async decideContinuation(signal: AbortSignal): Promise<void> {
    const approved = this.decide ? await abortable(this.decide(this.snapshot()!), signal) : false;
    signal.throwIfAborted();
    if (!approved) { this.refused = true; throw new TaskBudgetPaused(); }
    this.ceiling = this.spent + (this.step ?? 0);
  }
  private async beforeZeroRequest(signal?: AbortSignal): Promise<void> {
    const request = this.zeroPending
      ? this.zeroPending.then(() => this.decideZeroRequest(signal))
      : this.decideZeroRequest(signal);
    const pending = request.then(() => undefined, () => undefined);
    this.zeroPending = pending;
    void pending.then(() => { if (this.zeroPending === pending) this.zeroPending = undefined; });
    await abortable(request, signal);
  }
  private async decideZeroRequest(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.refused) throw new TaskBudgetPaused();
    const approved = this.decide ? await abortable(this.decide(this.snapshot()!), signal) : false;
    signal?.throwIfAborted();
    if (!approved) { this.refused = true; throw new TaskBudgetPaused(); }
    this.ceiling = this.spent;
  }
}
export type TaskRequestBudget = Pick<TaskUsageBudget, 'beforeRequest' | 'observe'>
  & Partial<Pick<TaskUsageBudget, 'beginRequest' | 'reservationContext' | 'extendReservation' | 'wish'>>;

export async function beginTaskBudgetRequest(budget?: TaskRequestBudget, signal?: AbortSignal,
  pause?: (operation: () => Promise<void>) => Promise<void>): Promise<() => void> {
  let release: (() => void) | undefined;
  let abandoned = false;
  const dispose = () => {
    const current = release;
    release = undefined;
    current?.();
  };
  const acquire = async () => {
    if (budget?.beginRequest) { release = await budget.beginRequest(signal); }
    else {
      await budget?.beforeRequest(signal);
      release = () => {};
    }
    if (abandoned || signal?.aborted) {
      dispose();
      signal?.throwIfAborted();
    }
  };
  try {
    if (pause) { await pause(acquire); }
    else { await acquire(); }
    signal?.throwIfAborted();
    return dispose;
  } catch (error) {
    abandoned = true;
    dispose();
    throw error;
  }
}

export function createTaskUsageBudget(decide?: TaskBudgetDecision, id?: string, wish?: WishRun): TaskUsageBudget {
  return new TaskUsageBudget(parseUsageBudget(persistentStorage.getItem(USAGE_BUDGET_KEY)).task, decide, id, wish);
}
