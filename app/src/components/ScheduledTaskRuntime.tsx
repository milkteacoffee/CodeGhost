import { useEffect } from 'react';
import { useAppDispatch, useAppSnapshot } from '../store/store';
import { isTauri } from '../api/keyring';
import { scheduledTaskStore } from '../api/scheduledTaskStore';
import { ScheduledTaskScheduler } from '../api/scheduledTaskScheduler';
import { notifyBackgroundTask } from '../api/taskNotifications';
import { recordExecutionLog } from '../api/executionLog';
import { appUpdate } from '../api/appUpdate';

let scheduler: ScheduledTaskScheduler | undefined;
let initialized: Promise<void> | undefined;
export const getScheduledTaskScheduler = () => scheduler;

export function ScheduledTaskRuntime() {
  const getSnapshot = useAppSnapshot();
  const dispatch = useAppDispatch();
  useEffect(() => {
    if (!isTauri()) { void scheduledTaskStore.refresh(); return; }
    if (!scheduler) {
      scheduler = new ScheduledTaskScheduler(scheduledTaskStore, {
        busy: () => appUpdate.getSnapshot().status === 'installing'
          || getSnapshot().sessions.work.some(session => session.status === 'run'),
        execute: async (task, run, signal) => {
          const { executeScheduledTask } = await import('../api/scheduledTaskExecution');
          const result = await executeScheduledTask(task, run, signal, { persist: async session => {
            dispatch({ type: 'UPSERT_BACKGROUND_SESSION', payload: session });
          } });
          void notifyBackgroundTask().catch(() => recordExecutionLog({ category: 'task', operation: 'task', phase: 'failure' }));
          return result;
        },
      });
    }
    const ensureReady = () => initialized ??= scheduler!.initialize().catch(error => { initialized = undefined; throw error; });
    const tick = () => { void ensureReady().then(() => scheduler!.tick()).catch(() => {
      recordExecutionLog({ category: 'task', operation: 'task', phase: 'failure', errorCode: 'storage' });
    }); };
    tick();
    const timer = window.setInterval(tick, 15_000);
    const retry = () => {
      void scheduler!.retry().then(tick).catch(() => recordExecutionLog({
        category: 'task', operation: 'task', phase: 'failure', errorCode: 'storage' }));
    };
    window.addEventListener('focus', tick);
    window.addEventListener('codeghost:scheduled-tasks-retry', retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
      window.removeEventListener('codeghost:scheduled-tasks-retry', retry);
    };
  }, [getSnapshot, dispatch]);
  return null;
}
