import type { RunActivity } from '../api/agentActivity';
import type { Message } from '../data/types';
import { runProgressLabel } from '../api/runProgress';
import { taskOutcome } from '../api/taskOutcome';

/** 仅投影已有执行和验证证据，不从正文推断成功，也不创建执行状态。 */
export function turnStatus(activity?: RunActivity, result?: Message, live = false) {
  const active = activity?.entries.filter(entry => entry.kind !== 'phase' && entry.status === 'running').length ?? 0;
  if (activity && !activity.ended) return { phase: activity.phase, live: true, active,
    label: runProgressLabel(activity) };
  if (!activity && live) return { phase: 'thinking', live: true, active: 0, label: '正在等待模型响应' };
  if (result?.stopRecord) return { phase: 'attention', live: false, active: 0, label: '停止结果未确认 · 请查看记录' };
  if (activity?.phase === 'stopped' || activity?.interrupted) return { phase: 'stopped', live: false, active: 0, label: '本轮已停止' };
  if (activity?.phase === 'error' || result?.t === 'error') return { phase: 'error', live: false, active: 0, label: '本轮失败 · 请查看记录' };
  if (result) {
    const outcome = taskOutcome({ ...result, rejectedCalls: 0 });
    if (result.partialResponse || result.taskInterruption) return { phase: 'attention', live: false, active: 0, label: '本轮未完成 · 可查看记录继续' };
    if (outcome.incomplete) return { phase: 'attention', live: false, active: 0, label: outcome.label };
    if (result.verification?.status === 'passed') return { phase: 'done', live: false, active: 0, label: '本轮结束 · 验证通过' };
    if (activity?.phase === 'attention' || result.commandWarnings) return { phase: 'attention', live: false, active: 0, label: '执行结束 · 有待核对记录' };
    return { phase: 'done', live: false, active: 0, label: activity?.completedTools ? '执行结束 · 未独立验证' : '已回复' };
  }
  return activity ? { phase: 'attention', live: false, active: 0, label: '记录已结束 · 结果未确认' } : undefined;
}
