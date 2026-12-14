/** 错误分类不修改供应商原始 message，也不依赖其语言或字符串模式。 */
export type ExecutionFailureKind = 'configuration' | 'provider' | 'internal' | 'stop_unconfirmed';

/** 来自宿主的有限停止观测，不根据中文错误文字推断进程已停止。 */
export interface GitStopFailure {
  kind: 'git_stop_unconfirmed';
  operation: string;
  cleanup_timeout_ms: number;
  process_exited: boolean;
  stdout_eof: boolean;
  stderr_eof: boolean;
  close_received: boolean;
  stream_error: boolean;
  kill_error: string;
}
export type StopFollowupStage = 'tool_observer' | 'plan_observer' | 'subtask_observer' | 'activity_observer'
  | 'session_persistence' | 'error_event' | 'result_event';
export interface StopFollowupFailure { stage: StopFollowupStage; message: string }

/** 附加收尾异常不能替代停止事实；每阶段保留首条，消息限制2000码元。 */
export function stopFollowupFailure(stage: StopFollowupStage, failure: unknown): StopFollowupFailure {
  let message: string;
  try { message = failure instanceof Error ? String(failure.message) : String(failure); }
  catch { message = '无法读取收尾错误信息'; }
  return { stage, message: message.slice(0, 2000) };
}
function copyStopFollowups(failures: readonly StopFollowupFailure[]): StopFollowupFailure[] {
  const stages = new Set<StopFollowupStage>();
  return failures.filter(failure => {
    if (stages.has(failure.stage)) return false;
    stages.add(failure.stage); return true;
  }).map(failure => ({ stage: failure.stage, message: failure.message.slice(0, 2000) }));
}

/** 只保存本地分发观测和隔离恢复位置，不代表已停止或已清理。 */
export interface StopIsolationRecovery {
  id: string;
  path: string;
  workspacePath: string;
  cleanup: 'deferred';
}
export interface StopFailureTask {
  id: string;
  title: string;
  status: string;
  stopFailure?: GitStopFailure;
  stopFailureSourceTaskId?: string;
  isolationRecovery?: StopIsolationRecovery;
  stopFollowupFailures?: StopFollowupFailure[];
  nested?: StopFailureContext;
}
export interface StopFailureContext {
  sourceTaskId: string;
  tasks: StopFailureTask[];
}
const stopFailures = new WeakMap<Error, GitStopFailure>();
const stopContexts = new WeakMap<Error, StopFailureContext>();
const stopFollowups = new WeakMap<Error, StopFollowupFailure[]>();

export function parseGitStopFailure(value: unknown): GitStopFailure | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fact = value as Record<string, unknown>;
  if (fact.kind !== 'git_stop_unconfirmed' || typeof fact.operation !== 'string'
    || !fact.operation.trim() || fact.operation.length > 128
    || !Number.isInteger(fact.cleanup_timeout_ms) || (fact.cleanup_timeout_ms as number) < 1
    || (fact.cleanup_timeout_ms as number) > 2000 || typeof fact.kill_error !== 'string'
    || fact.kill_error.length > 2000) return undefined;
  const flags = ['process_exited', 'stdout_eof', 'stderr_eof', 'close_received', 'stream_error'] as const;
  if (flags.some(key => typeof fact[key] !== 'boolean')) return undefined;
  if (fact.process_exited && fact.stdout_eof && fact.stderr_eof && fact.close_received && !fact.stream_error) return undefined;
  return { kind: 'git_stop_unconfirmed', operation: fact.operation, cleanup_timeout_ms: fact.cleanup_timeout_ms as number,
    process_exited: fact.process_exited as boolean, stdout_eof: fact.stdout_eof as boolean,
    stderr_eof: fact.stderr_eof as boolean, close_received: fact.close_received as boolean,
    stream_error: fact.stream_error as boolean, kill_error: fact.kill_error };
}

export function markStopUnconfirmed<T extends Error>(error: T, failure: GitStopFailure, context?: StopFailureContext,
  followups?: readonly StopFollowupFailure[]): T {
  stopFailures.set(error, { ...failure });
  if (context) stopContexts.set(error, structuredClone(context));
  if (followups) stopFollowups.set(error, copyStopFollowups(followups));
  return markExecutionFailure(error, 'stop_unconfirmed');
}

export function getStopUnconfirmed(error: unknown): GitStopFailure | undefined {
  const failure = error instanceof Error ? stopFailures.get(error) : undefined;
  return failure ? { ...failure } : undefined;
}
export function getStopFailureContext(error: unknown): StopFailureContext | undefined {
  const context = error instanceof Error ? stopContexts.get(error) : undefined;
  return context ? structuredClone(context) : undefined;
}
export function addStopFollowupFailure(error: unknown, stage: StopFollowupStage, failure: unknown): void {
  if (!(error instanceof Error) || !getStopUnconfirmed(error)) return;
  stopFollowups.set(error, copyStopFollowups([...(stopFollowups.get(error) ?? []), stopFollowupFailure(stage, failure)]));
}
export function getStopFollowupFailures(error: unknown): StopFollowupFailure[] {
  return error instanceof Error ? copyStopFollowups(stopFollowups.get(error) ?? []) : [];
}
const kinds = new WeakMap<Error, ExecutionFailureKind>();
export function markExecutionFailure<T extends Error>(error: T, kind: ExecutionFailureKind): T {
  kinds.set(error, kind);
  return error;
}
export function executionFailureExitCode(error: unknown, signal?: AbortSignal): number {
  const kind = error instanceof Error ? kinds.get(error) : undefined;
  // 已取消不代表停止已确认：保留需要人工核查的宿主失败优先级。
  if (kind === 'stop_unconfirmed') return 6;
  if (signal?.aborted) return 5;
  return kind === 'configuration' ? 3 : kind === 'provider' ? 4 : 6;
}
