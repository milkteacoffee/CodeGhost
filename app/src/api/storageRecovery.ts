import { storageFailure } from './storageFailure';

const RECOVERY_DELAYS_MS = [400, 1_000, 2_000, 4_000] as const;
type RecoveryEntry = {
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
  waiting?: Promise<void>;
  release?: () => void;
  retry: () => void;
};

/** 按键有限退避；定时器不占用原生串行队列，调用方负责重新读取最新待保存内容。 */
export function createStorageRecovery() {
  const entries = new Map<string, RecoveryEntry>();
  const clear = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entries.delete(key);
    entry.release?.();
  };
  return {
    clear,
    defer(key: string, error: unknown, retry: () => void): boolean {
      const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
      if (storageFailure(error)?.code !== 'busy' && !detail.includes('STORAGE_REPLACE_DENIED')) {
        clear(key);
        return false;
      }
      const entry = entries.get(key) ?? { attempts: 0, retry };
      entry.retry = retry;
      if (entry.timer !== undefined) return true;
      const delay = RECOVERY_DELAYS_MS[entry.attempts];
      if (delay === undefined) return false;
      entry.attempts += 1;
      entry.waiting = new Promise<void>(resolve => { entry.release = resolve; });
      entry.timer = setTimeout(() => {
        entry.timer = undefined;
        const release = entry.release;
        entry.waiting = undefined;
        entry.release = undefined;
        try { entry.retry(); } finally { release?.(); }
      }, delay);
      entries.set(key, entry);
      return true;
    },
    async wait(keys?: readonly string[]): Promise<void> {
      await Promise.all([...entries].filter(([key]) => !keys || keys.includes(key)).map(([, entry]) => entry.waiting));
    },
  };
}
