import { invoke } from '@tauri-apps/api/core';
import { readLiveProcess, refreshLiveProcesses, resolveLiveProcess } from './processes';
import { detectPreviewUrl } from './previewServer';

export interface ProcessServiceResult {
  process_id: string;
  pid: number;
  url: string;
  ready: boolean;
  http_status: number | null;
  elapsed_ms: number;
  body_preview: string;
  body_truncated: boolean;
  error: string;
  checkedAt: number;
}

export function serviceCheckUrl(input: string): string {
  if (typeof input !== 'string' || input.length > 8192 || /[\s\x00-\x1f\x7f]/.test(input)) throw new Error('请输入不含空白的本机 HTTP/HTTPS 地址');
  let url: URL;
  try { url = new URL(input); } catch { throw new Error('请输入完整的服务地址，例如 http://127.0.0.1:3000/health'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.port === '0') throw new Error('服务检测仅支持不含账号密码的本机回环地址');
  url.hash = '';
  return url.href;
}

export async function detectProcessService(handle: string, workspace: string): Promise<string> {
  const { snapshot } = await readLiveProcess(handle, workspace);
  return detectPreviewUrl(snapshot.stdout + '\n' + snapshot.stderr).url || '';
}

const checking = new Set<string>();

export async function checkProcessService(handle: string, workspace: string, input: string, signal?: AbortSignal): Promise<ProcessServiceResult> {
  const url = serviceCheckUrl(input);
  signal?.throwIfAborted();
  const process = resolveLiveProcess(handle, workspace);
  if (process.exited) throw new Error('进程已退出，请先检查日志；不会自动重启服务');
  if (checking.has(handle)) throw new Error('此服务正在检测，请等待或取消本次检测');
  const requestId = 'service-check-' + crypto.randomUUID();
  const cancel = () => { void invoke('cancel_command', { commandId: requestId }).catch(() => undefined); };
  checking.add(handle);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await invoke<Omit<ProcessServiceResult, 'checkedAt'>>('check_process_service', { processId: process.id, pid: process.pid, url, requestId });
    signal?.throwIfAborted();
    const current = resolveLiveProcess(handle, workspace);
    if (current.exited || result.process_id !== current.id || result.pid !== current.pid || result.url !== url) {
      throw new Error('服务身份或生命周期已变化，本次检测结果不再有效');
    }
    return { ...result, checkedAt: Date.now() };
  } finally {
    signal?.removeEventListener('abort', cancel);
    checking.delete(handle);
    await refreshLiveProcesses().catch(() => undefined);
  }
}
