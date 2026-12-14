import { persistentStorage } from './persistentKv';
import { isTauri } from './keyring';

const TASK_ATTENTION_KEY = 'codeghost.task-attention.v1';

export function getTaskAttentionEnabled(): boolean {
  try { return persistentStorage.getItem(TASK_ATTENTION_KEY) === 'true'; } catch { return false; }
}

function saveTaskAttentionEnabled(enabled: boolean): void {
  try { persistentStorage.setItem(TASK_ATTENTION_KEY, String(enabled)); } catch { /* 保留当前运行状态 */ }
}

async function requestTaskAttention(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('notify_task_attention');
}

/** 仅由用户主动开启。便携版使用任务栏注意请求，无需安装或系统通知权限。 */
export async function setTaskAttentionEnabled(enabled: boolean): Promise<boolean> {
  if (!enabled) {
    saveTaskAttentionEnabled(false);
    return false;
  }
  if (!isTauri()) throw new Error('任务栏提醒仅在 CodeGhost 桌面端可用');
  await requestTaskAttention();
  saveTaskAttentionEnabled(true);
  return true;
}

export async function notifyBackgroundTask(): Promise<boolean> {
  if (!getTaskAttentionEnabled() || !isTauri()) return false;
  await requestTaskAttention();
  return true;
}
