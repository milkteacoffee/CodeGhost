// ══════════════════════════════════════════════════
// 终端 API - 前端调用
// ══════════════════════════════════════════════════

import { invoke } from '@tauri-apps/api/core';
import type { NativeExecutionMode } from '../data/types';
import { sessionFileCache } from './sessionFileCache';
import { parseCommandDiagnostics, parseCommandTestFailures, type CommandDiagnostic, type CommandTestFailure } from './diagnostics';
import type { CommandFileEvidence } from './commandFileEvidence';

interface CommandRequest {
  cmd: string; args: string[]; cwd?: string; timeoutSecs?: number; env?: Record<string, string>;
  workspacePath?: string; trackWorkspaceChanges: boolean; executionMode?: NativeExecutionMode; operationId?: string;
}

export interface CommandIntent {
  ticket: string;
  directory: string;
  environment: string;
  boundary?: import('./commandBoundary').CommandBoundary;
}
export class CommandNotStarted extends Error {}

export async function prepareCommand(request: CommandRequest): Promise<CommandIntent> {
  const intent = await invoke<CommandIntent>('prepare_command', { request });
  if (!intent || !/^[a-f0-9]{64}$/.test(intent.ticket) || typeof intent.directory !== 'string' ||
      !intent.directory.trim() || typeof intent.environment !== 'string' || !intent.environment.trim()) {
    throw new CommandNotStarted('命令准备回执不完整，已阻止执行');
  }
  return intent;
}

export async function discardCommand(intent: CommandIntent): Promise<void> {
  // 已核销的凭据不能重用。宿主断开时由有效期或宿主退出清理，不覆盖执行回执。
  try { await invoke('discard_command', { ticket: intent.ticket }); } catch { /* best effort */ }
}

export interface CommandResult {
  success: boolean;
  cancelled?: boolean;
  sandboxed?: boolean;
  outcome_unknown?: boolean;
  truncated?: boolean;
  output_truncated?: boolean;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  diagnostics: CommandDiagnostic[];
  test_failures: CommandTestFailure[];
  workspace_changes?: CommandFileEvidence & { reason?: string };
}

/**
 * 执行 shell 命令
 */
export async function execCommand(
  cmd: string,
  args: string[] = [],
  cwd?: string,
  timeoutSecs?: number,
  env?: Record<string, string>,
  workspacePath?: string,
  trackWorkspaceChanges = false,
  signal?: AbortSignal,
  executionMode?: NativeExecutionMode,
  operationId?:string,
  prepared?: CommandIntent,
): Promise<CommandResult> {
  signal?.throwIfAborted();
  sessionFileCache.invalidate();
  const commandId = signal ? crypto.randomUUID() : undefined;
  let cancellation: Promise<void> | undefined;
  let cancellationError: unknown;
  const cancel = () => {
    cancellation ??= invoke<void>('cancel_command', { commandId }).catch(error => { cancellationError = error; });
  };
  const request = { cmd, args, cwd, timeoutSecs, env, workspacePath, trackWorkspaceChanges, executionMode, ...(operationId ? { operationId } : {}) };
  const intent = prepared ?? await prepareCommand(request);
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    // Await native cleanup and file observations before releasing the task's workspace.
    const result = await invoke<Omit<CommandResult, 'diagnostics' | 'test_failures'> | { not_started: true; error: string }>(
      'exec_command', { ...request, commandId, commandTicket: intent.ticket });
    await cancellation;
    if ('not_started' in result) throw new CommandNotStarted(result.error);
    if (cancellationError) result.stderr += '\n停止请求未送达；已等待命令实际结束，请检查执行结果。';
    return {
      ...result,
      diagnostics: parseCommandDiagnostics(result.stdout, result.stderr),
      test_failures: parseCommandTestFailures(result.stdout, result.stderr),
    };
  } finally {
    sessionFileCache.invalidate();
    signal?.removeEventListener('abort', cancel);
    if (!prepared) await discardCommand(intent);
  }
}

/**
 * 检查命令是否存在
 */
export async function commandExists(cmd: string): Promise<boolean> {
  return invoke<boolean>('command_exists', { cmd });
}
