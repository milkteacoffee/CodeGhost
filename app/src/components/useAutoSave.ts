import { useCallback, useEffect, useRef, useState } from 'react';
import { AutoSaveQueue, type AutoSaveStatus } from '../api/autoSaveQueue';
export { MODEL_AUTO_SAVE_DELAY_MS } from '../api/autoSaveQueue';
export type SaveLeaveGuard = (guard?: () => Promise<boolean>) => void;

export function useAutoSave(delay?: number, onBeforeLeave?: SaveLeaveGuard) {
  const [status, setStatus] = useState<AutoSaveStatus>('idle');
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const queue = useRef<AutoSaveQueue | null>(null);
  const children = useRef(new Map<string, () => Promise<boolean>>());
  if (!queue.current) queue.current = new AutoSaveQueue((next, message) => {
    if (mounted.current) { setStatus(next); setError(message ?? ''); }
  }, delay);
  const flush = useCallback(async () => {
    if (!await queue.current!.flush()) return false;
    for (const guard of [...children.current.values()]) {
      if (!await guard()) return false;
    }
    return queue.current!.flush();
  }, []);
  const register = useCallback((scope: string, guard?: () => Promise<boolean>) => {
    if (guard) children.current.set(scope, guard); else children.current.delete(scope);
  }, []);
  useEffect(() => { onBeforeLeave?.(flush); return () => onBeforeLeave?.(undefined); }, [onBeforeLeave, flush]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; void queue.current!.flush(); }; }, []);
  return { status, error, schedule: (identity: string, write: () => Promise<void>, scope?: string, wait?: number) => queue.current!.schedule(identity, write, scope, wait),
    flush, register, retry: () => queue.current!.retry() };
}
