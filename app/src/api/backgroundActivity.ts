import { backgroundWork } from './backgroundWork';
import { controlLiveProcess, hasRunningProcesses, liveProcessState, processRefreshSnapshot, refreshLiveProcesses, resolveLiveProcess } from './processes';

export const OPEN_BACKGROUND_MANAGER = 'codeghost:background-manager';
export function openBackgroundManager() { window.dispatchEvent(new Event(OPEN_BACKGROUND_MANAGER)); }
export function hasUpdateBlockers() {
  return backgroundWork.getSnapshot().work.length > 0 || hasRunningProcesses() || Boolean(processRefreshSnapshot().error);
}

export async function acquireUpdateIdle() {
  const release = backgroundWork.acquireUpdate();
  try {
    await refreshLiveProcesses();
    if (hasRunningProcesses()) { throw new Error('还有后台进程正在运行，请在后台运行中查看并停止后更新'); }
    return release;
  } catch (error) { release(); throw error; }
}

export async function stopBackgroundProcess(handle: string, workspace: string) {
  resolveLiveProcess(handle, workspace);
  try { await controlLiveProcess(handle, workspace, 'stop'); }
  catch (error) {
    if (liveProcessState(handle, workspace) !== 'exited') { throw error; }
  }
}
