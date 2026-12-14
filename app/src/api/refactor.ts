import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getStopUnconfirmed, markStopUnconfirmed } from './executionFailure';
import { workspacesOverlap } from './runScheduler';

export interface BatchProgress {
  id: string;
  label: string;
  phase: 'applying' | 'rolling_back' | 'committed';
  completed: number;
  total: number;
  path?: string;
}

export interface BatchReport {
  id: string;
  label: string;
  status: 'committed' | 'rolled_back' | 'recovery_required';
  changed: string[];
  reverted: string[];
  conflicts: string[];
  error?: string;
}

export interface Isolation {
  id: string;
  taskId: string;
  path: string;
  pathIdentity: string;
  paths: string[];
  status: string;
  error?: string;
}

export interface IsolationResult {
  id: string;
  status: 'merged' | 'integrated' | 'committed' | 'discarded' | 'failed' | 'conflict';
  cleaned: boolean;
  integrationKind?: 'git-merge' | 'patch';
  batch?: BatchReport;
  patch?: string;
  error?: string;
}

export interface RecoveryList { batches: BatchReport[]; isolations: Isolation[] }
export interface RefactorContext {
  workspacePath: string;
  signal?: AbortSignal;
  onProgress?: (progress: BatchProgress) => void;
}

const queues = new Map<string, Promise<void>>();
const uncertainWorkspaces = new Map<string, Error>();
const criticalUncertainties = new WeakSet<Error>();
const RECOVERY_READS = new Set(['list_recoveries', 'inspect_isolation', 'read_isolation_patch']);
const COMPLETED_ERROR = 'CODEGHOST_REFACTOR_ENDED: ';
const CRITICAL_OPERATIONS = new Set(['finish_isolated_candidate', 'complete_isolation_integration',
  'cleanup_verified_integration', 'rollback_isolation_integration']);

function validCriticalReceipt(request: Record<string, unknown>, value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const result = value as Record<string, unknown>;
  if (result.id !== request.id) return false;
  if (request.operation === 'rollback_isolation_integration') {
    return ['not_started', 'rolled_back'].includes(String(result.status)) && result.filesPreserved === true;
  }
  if (typeof result.cleaned !== 'boolean') return false;
  if (request.operation === 'cleanup_verified_integration') return result.status === 'merged' && result.cleaned;
  if (request.operation === 'complete_isolation_integration') {
    return result.status === 'committed' && !result.cleaned || result.status === 'merged' && result.cleaned;
  }
  if (result.status === 'integrated' && !result.cleaned) {
    if (result.batch == null) return result.patch === '';
    const batch = result.batch as Record<string, unknown>;
    return batch.status === 'committed' && Array.isArray(batch.changed) && batch.changed.every(path => typeof path === 'string');
  }
  return ['conflict', 'failed'].includes(String(result.status)) && !result.cleaned;
}

export class RefactorCompletedCancellationError extends Error {
  readonly result: unknown;

  constructor(message: string, result: unknown) {
    super(message);
    this.result = result;
  }
}

export async function refactorOperation<Result>(request: Record<string, unknown>, context: RefactorContext): Promise<Result> {
  const key = context.workspacePath.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
  const previous = queues.get(key) || Promise.resolve();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  queues.set(key, pending);
  await previous;
  try {
    const uncertain = [...uncertainWorkspaces].find(([workspace]) => workspacesOverlap(workspace, key))?.[1];
    if (uncertain && !RECOVERY_READS.has(String(request.operation))) throw uncertain;
    return await invokeRefactor<Result>(request, context);
  } catch (error) {
    if (error instanceof Error && criticalUncertainties.has(error)) uncertainWorkspaces.set(key, error);
    throw error;
  }
  finally { release(); if (queues.get(key) === pending) queues.delete(key); }
}

async function invokeRefactor<Result>(request: Record<string, unknown>, context: RefactorContext): Promise<Result> {
  if (!context.workspacePath.trim()) throw new Error('重构需要明确的授权工作区');
  context.signal?.throwIfAborted();
  const operationId = `op-${crypto.randomUUID()}`;
  let unlisten: (() => void) | undefined;
  const desktop = typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__)
    && !window.__CODEGHOST_TEST__ && !('__CODEGHOST_HEADLESS__' in window);
  if (desktop && context.onProgress) {
    unlisten = await listen<{ operationId: string; progress: BatchProgress }>('refactor-progress', event => {
      if (event.payload.operationId === operationId) context.onProgress?.(event.payload.progress);
    });
  }
  let cancellationError: unknown;
  let cancellation: Promise<unknown> | undefined;
  const cancel = () => { cancellation = invoke('cancel_refactor', { workspacePath: context.workspacePath, operationId })
    .catch(error => { cancellationError = error; }); };
  context.signal?.addEventListener('abort', cancel, { once: true });
  let dispatched = false;
  try {
    if (context.signal?.aborted) throw context.signal.reason;
    dispatched = true;
    const result = await invoke<Result>('refactor_operation', { workspacePath: context.workspacePath, operationId, request });
    if (CRITICAL_OPERATIONS.has(String(request.operation)) && !validCriticalReceipt(request, result)) {
      throw new Error('原生关键操作回执无效；必须核对恢复记录');
    }
    await cancellation;
    if (cancellationError) throw new RefactorCompletedCancellationError(
      `取消请求未送达；原生操作已结束，以下结果保留实际提交状态，请检查批次恢复记录：${String(cancellationError)}`, result);
    return result;
  } catch (error) {
    if (!dispatched || !CRITICAL_OPERATIONS.has(String(request.operation)) || error instanceof RefactorCompletedCancellationError) throw error;
    if (getStopUnconfirmed(error) && error instanceof Error) { criticalUncertainties.add(error); throw error; }
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith(COMPLETED_ERROR)) throw new Error(message.slice(COMPLETED_ERROR.length), { cause: error });
    // 传输错误、线程崩溃及畸形回执都不能证明原生写操作已结束，禁止竞争回退/清理。
    const uncertain = markStopUnconfirmed(new Error('原生操作结果和停止状态未确认；保留分支与工作树等待核对', { cause: error }), {
      kind: 'git_stop_unconfirmed', operation: String(request.operation), cleanup_timeout_ms: 1,
      process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false,
      stream_error: true, kill_error: 'Missing trusted native completion receipt',
    });
    criticalUncertainties.add(uncertain); throw uncertain;
  } finally {
    context.signal?.removeEventListener('abort', cancel);
    unlisten?.();
  }
}

export function listRefactorRecoveries(workspacePath: string): Promise<RecoveryList> {
  return refactorOperation({ operation: 'list_recoveries' }, { workspacePath });
}

export function describeBatchProgress(progress: BatchProgress): string {
  return progress.phase === 'rolling_back' ? `正在回退 ${progress.completed}/${progress.total} 个文件`
    : progress.phase === 'committed' ? `${progress.label}：已完成 ${progress.total} 个文件`
    : `${progress.label} ${progress.completed}/${progress.total}`;
}
