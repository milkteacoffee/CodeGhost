import { useSyncExternalStore } from 'react';
import { backgroundWork } from '../api/backgroundWork';
import { liveProcessRevision, managedProcesses, processRefreshSnapshot, subscribeLiveProcesses } from '../api/processes';

export function useBackgroundStatus() {
  const tasks = useSyncExternalStore(backgroundWork.subscribe, backgroundWork.getSnapshot);
  useSyncExternalStore(subscribeLiveProcesses, liveProcessRevision, liveProcessRevision);
  const processes = managedProcesses();
  const running = processes.filter(process => !process.exited);
  const refresh = processRefreshSnapshot();
  return { tasks, processes, running, refresh, busy: tasks.work.length > 0 || running.length > 0 || Boolean(refresh.error) };
}
