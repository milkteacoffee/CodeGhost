import { invoke } from '@tauri-apps/api/core';

let sequence = 0;

export async function invokeNativeOperation<Result>(command: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Result> {
  signal?.throwIfAborted();
  if (['write_file','replace_text','write_binary_file','delete_file','create_dir','remove_empty_dir','guarded_task_edit'].includes(command)) {
    const ticket = await invoke<string>('prepare_file_action', { operation: command, parameters: args });
    if (!/^[a-f0-9]{64}$/.test(ticket)) throw new Error('文件授权无效');
    try {
      signal?.throwIfAborted();
      return await dispatchOperation<Result>(command, { ...args, fileTicket: ticket }, signal);
    } finally {
      await invoke('discard_file_action', { ticket }).catch(() => undefined);
    }
  }
  return dispatchOperation<Result>(command, args, signal);
}

async function dispatchOperation<Result>(command: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Result> {
  if (!signal) return invoke<Result>(command, args);
  const commandId = `native-operation-${Date.now()}-${++sequence}`;
  const cancel = () => { void invoke('cancel_command', { commandId }).catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await invoke<Result>(command, { ...args, __codeghostOperationId: commandId });
  } finally { signal.removeEventListener('abort', cancel); }
}
