import { invoke } from '@tauri-apps/api/core';

let sequence = 0;

export async function invokeNativeOperation<Result>(command: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Result> {
  signal?.throwIfAborted();
  if (!signal) return invoke<Result>(command, args);
  const commandId = `native-operation-${Date.now()}-${++sequence}`;
  const cancel = () => { void invoke('cancel_command', { commandId }).catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await invoke<Result>(command, { ...args, __codeghostOperationId: commandId });
  } finally { signal.removeEventListener('abort', cancel); }
}
