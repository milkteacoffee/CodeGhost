export function createCoalescedTask() {
  let pending: (() => Promise<void>) | undefined;
  let running: Promise<void> | undefined;
  return {
    run(task: () => Promise<void>): Promise<void> {
      pending = task;
      if (!running) {
        running = Promise.resolve().then(async () => {
          try {
            while (pending) {
              const next = pending;
              pending = undefined;
              await next();
            }
          } finally {
            pending = undefined;
            running = undefined;
          }
        });
      }
      return running;
    },
    invalidate() { pending = undefined; },
  };
}
