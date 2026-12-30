import { addStopFollowupFailure, getStopFailureContext, getStopFollowupFailures, getStopUnconfirmed, parseGitStopFailure,
  type GitStopFailure, type StopFailureContext, type StopFailureTask, type StopFollowupFailure, type StopFollowupStage } from './executionFailure';
import type { Message } from '../data/types';
import type { StreamPatch } from './streamBatch';
import { redactStreamingCredentialText } from './credentialRedaction';
import { captureTurnContext, validContextMessages } from './sessionContextReplay';
import type { ChatMessage } from './chat';

export function interruptedDesktopResponse(snapshot: StreamPatch, context: {
  cancelled: boolean; stopReason?: string; runId: string; taskWorkspacePath: string; checkpointRunId?: string; time: string;
  contextMessages?: ChatMessage[];
}): Message | undefined {
  const text = redactStreamingCredentialText(snapshot.streamText ?? '').trim();
  const retained = validContextMessages(context.contextMessages) ? context.contextMessages : undefined;
  if (!text && !retained) return undefined;
  const reason = context.stopReason ?? (context.cancelled ? '用户停止，本次回复已中断' : '执行异常，本次回复已中断');
  const savedText = `> ${reason}${context.stopReason ? '' : '；'}以下为已接收的部分内容，不代表完整回复、操作成功或任务完成。\n\n${text || '已保留本轮工具上下文，可在后续对话中继续核对。'}`;
  return {
    t: 'text', partialResponse: true, runId: context.runId, taskWorkspacePath: context.taskWorkspacePath,
    checkpointRunId: context.checkpointRunId, time: context.time,
    text: savedText,
    ...(retained ? { contextMessages: captureTurnContext(retained, new Set(), savedText) } : {}),
  };
}

/** 已观察到的失败记录；恢复/导入仅展示，不重建Error标记或工作区权限。 */
export interface DesktopStopRecord {
  kind: 'stop_unconfirmed';
  primaryError: string;
  stopFailure: GitStopFailure;
  stopContext?: StopFailureContext;
  stopFollowupFailures: StopFollowupFailure[];
  detailsTruncated?: boolean;
}
const stages: StopFollowupStage[] = ['tool_observer', 'plan_observer', 'subtask_observer', 'activity_observer', 'session_persistence', 'error_event', 'result_event'];
const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;

/** 本地与便携历史采用同一有界恢复口径：最多64任务、4层、每字段4096码元。 */
export function restoreDesktopStopRecord(value: unknown): DesktopStopRecord | undefined {
  const row = object(value);
  if (row?.kind !== 'stop_unconfirmed' || typeof row.primaryError !== 'string') return undefined;
  const stopFailure = parseGitStopFailure(row.stopFailure);
  if (!stopFailure) return undefined;
  let truncated = row.detailsTruncated === true;
  const text = (value: unknown, limit = 4096): string | undefined => {
    if (typeof value !== 'string') return undefined;
    if (value.length > limit) truncated = true;
    return value.slice(0, limit);
  };
  const followups = (value: unknown): StopFollowupFailure[] => {
    if (!Array.isArray(value)) return [];
    const seen = new Set<StopFollowupStage>();
    const result: StopFollowupFailure[] = [];
    for (const item of value.slice(0, 64)) {
      const row = object(item);
      if (!row || !stages.includes(row.stage as StopFollowupStage) || typeof row.message !== 'string' || seen.has(row.stage as StopFollowupStage)) continue;
      seen.add(row.stage as StopFollowupStage);
      result.push({ stage: row.stage as StopFollowupStage, message: text(row.message, 2000)! });
    }
    if (value.length > 64) truncated = true;
    return result;
  };
  let remaining = 64;
  const context = (value: unknown, depth: number): StopFailureContext | undefined => {
    const row = object(value);
    if (!row || typeof row.sourceTaskId !== 'string' || !Array.isArray(row.tasks)) return undefined;
    if (depth >= 4 || remaining <= 0) { truncated = true; return undefined; }
    const tasks: StopFailureTask[] = [];
    if (row.tasks.length > remaining) truncated = true;
    for (const item of row.tasks.slice(0, remaining)) {
      if (remaining <= 0) { truncated = true; break; }
      const task = object(item);
      if (!task || typeof task.id !== 'string' || typeof task.title !== 'string' || typeof task.status !== 'string') continue;
      remaining--;
      const recovery = object(task.isolationRecovery);
      const isolationRecovery = recovery?.cleanup === 'deferred' && typeof recovery.id === 'string'
        && typeof recovery.path === 'string' && typeof recovery.workspacePath === 'string'
        ? { id: text(recovery.id)!, path: text(recovery.path)!, workspacePath: text(recovery.workspacePath)!, cleanup: 'deferred' as const } : undefined;
      tasks.push({ id: text(task.id)!, title: text(task.title)!, status: text(task.status)!,
        stopFailure: parseGitStopFailure(task.stopFailure), stopFailureSourceTaskId: text(task.stopFailureSourceTaskId),
        isolationRecovery, stopFollowupFailures: followups(task.stopFollowupFailures), nested: context(task.nested, depth + 1) });
    }
    return { sourceTaskId: text(row.sourceTaskId)!, tasks };
  };
  const primaryError = text(row.primaryError)!;
  const stopContext = context(row.stopContext, 0);
  const stopFollowupFailures = followups(row.stopFollowupFailures);
  return { kind: 'stop_unconfirmed', primaryError, stopFailure, stopContext, stopFollowupFailures,
    ...(truncated ? { detailsTruncated: true } : {}) };
}

/** 已观察停止事实后的同步收尾；回调每项仅一次，失败不会阻断后续错误记录。 */
export function closeDesktopFailure(error: Error, signal: AbortSignal | undefined, observers: {
  finishActivity: (phase: 'error' | 'stopped', detail: string) => void;
  interruptPlan: (reason: string) => void;
}) {
  const failure = projectDesktopFailure(error, signal);
  const observe = (stage: StopFollowupStage, action: () => void) => {
    if (!failure.stopRecord) { action(); return; }
    try { action(); }
    catch (observerError) { addStopFollowupFailure(error, stage, observerError); }
  };
  observe('activity_observer', () => observers.finishActivity(failure.phase, failure.activityDetail));
  observe('plan_observer', () => observers.interruptPlan(failure.planReason));
  // 观察器执行后重新读取Error记录，避免遗漏新收尾失败或复用回调可修改的副本。
  return projectDesktopFailure(error, signal);
}

export function projectDesktopFailure(error: Error, signal?: AbortSignal) {
  const fact = getStopUnconfirmed(error);
  const stopRecord = fact ? restoreDesktopStopRecord({ kind: 'stop_unconfirmed', primaryError: error.message,
    stopFailure: fact, stopContext: getStopFailureContext(error), stopFollowupFailures: getStopFollowupFailures(error) }) : undefined;
  // 已请求取消不能证明Git进程已停止；失败事实必须优先于signal状态。
  const cancelled = !stopRecord && Boolean(signal?.aborted);
  return {
    stopRecord, cancelled,
    phase: cancelled ? 'stopped' as const : 'error' as const,
    label: stopRecord ? '停止未确认' : cancelled ? '已中断' : '失败',
    activityDetail: stopRecord ? '停止未确认，请核查进程、工具记录和隔离恢复位置'
      : cancelled ? '任务已停止，已发生的变更请在右栏审查' : '任务执行失败，请查看对话中的错误信息',
    planReason: stopRecord ? '停止未确认。请核查进程和隔离恢复位置；已发生的操作不会自动撤销。'
      : cancelled ? '任务已中断。已执行的操作不会自动撤销，请检查工作区后继续。'
        : '执行异常停止，部分操作可能已经生效。请检查工具记录和工作区后继续。',
    meta: stopRecord ? '停止未确认，请核查进程与隔离恢复记录'
      : cancelled ? '用户已中断本次任务' : `执行失败：${error.message.slice(0, 120)}`,
  };
}
