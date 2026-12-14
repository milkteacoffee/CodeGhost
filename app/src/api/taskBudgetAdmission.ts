interface AdmissionWaiter {
  grant: () => void;
}

export class TaskBudgetAdmission {
  private held = false;
  private readonly waiting: AdmissionWaiter[] = [];

  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (!this.held) {
      this.held = true;
      return this.createRelease();
    }
    return new Promise((resolve, reject) => {
      const cancel = () => {
        const index = this.waiting.indexOf(waiter);
        if (index < 0) { return; }
        this.waiting.splice(index, 1);
        signal?.removeEventListener('abort', cancel);
        reject(signal?.reason);
      };
      const waiter: AdmissionWaiter = {
        grant: () => {
          signal?.removeEventListener('abort', cancel);
          resolve(this.createRelease());
        },
      };
      this.waiting.push(waiter);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) { cancel(); }
    });
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) { return; }
      released = true;
      const next = this.waiting.shift();
      if (next) { next.grant(); }
      else { this.held = false; }
    };
  }
}
