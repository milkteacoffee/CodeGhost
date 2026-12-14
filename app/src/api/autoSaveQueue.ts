export type AutoSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';
export const MODEL_AUTO_SAVE_DELAY_MS = 10_000;
type Save = { identity: string; scope: string; readyAt: number; write: () => Promise<void> };

/** 单写者、最后一稿优先。失败不循环重试，不向模型发请求。 */
export class AutoSaveQueue {
  private pending = new Map<string, Save>();
  private failed?: Save;
  private failureMessage = '';
  private running?: Promise<boolean>;
  private timer?: ReturnType<typeof setTimeout>;
  private saved = new Map<string, string>();
  private changed: (status: AutoSaveStatus, error?: string) => void;
  private delay: number;
  constructor(changed: (status: AutoSaveStatus, error?: string) => void, delay = 300) { this.changed = changed; this.delay = delay; }
  schedule(identity: string, write: Save['write'], scope = 'default', delay = this.delay) {
    if (identity === this.saved.get(scope) && !this.running) {
      // 改回已保存值即撤销这一作用域的失败草稿，不能继续保留旧错误或旧待写入项。
      this.pending.delete(scope);
      if (this.failed?.scope === scope) { this.failed = undefined; this.failureMessage = ''; }
      this.armTimer();
      this.changed(this.pending.size ? 'pending' : this.failed ? 'error' : 'saved', this.failureMessage || undefined);
      return;
    }
    this.pending.set(scope, { identity, write, scope, readyAt: Date.now() + delay });
    if (this.failed?.scope === scope) { this.failed = undefined; this.failureMessage = ''; }
    this.changed('pending');
    this.armTimer();
  }
  flush(): Promise<boolean> {
    return this.run(true);
  }
  private armTimer() {
    clearTimeout(this.timer);
    if (this.running || !this.pending.size) return;
    const readyAt = Math.min(...Array.from(this.pending.values(), save => save.readyAt));
    this.timer = setTimeout(() => { void this.run(false); }, Math.max(0, readyAt - Date.now()));
  }
  private run(force: boolean): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.running) return force
      ? this.running.then(saved => !saved ? false : this.flush()) : this.running;
    if (!this.pending.size && this.failed) return Promise.resolve(false);
    this.running = this.drain(force).finally(() => { this.running = undefined; this.armTimer(); });
    return this.running;
  }
  private async drain(force: boolean) {
    while (this.pending.size) {
      const save = Array.from(this.pending.values()).find(entry => force || entry.readyAt <= Date.now());
      if (!save) break;
      this.pending.delete(save.scope);
      if (save.identity === this.saved.get(save.scope)) continue;
      this.changed('saving');
      try { await save.write(); this.saved.set(save.scope, save.identity); }
      catch (error) {
        // 旧稿的失败不能覆盖保存过程中已经输入的新稿；新稿仍按自己的静默时间保存。
        if (this.pending.has(save.scope)) continue;
        this.failed = save; this.failureMessage = error instanceof Error ? error.message : '保存失败，修改已保留';
        this.changed('error', this.failureMessage); return false;
      }
    }
    if (this.failed) { this.changed('error', this.failureMessage); return false; }
    this.changed(this.pending.size ? 'pending' : 'saved'); return true;
  }
  retry() {
    if (this.failed) { const save = this.failed; this.failed = undefined; if (!this.pending.has(save.scope)) this.pending.set(save.scope, save); }
    return this.flush();
  }
}
