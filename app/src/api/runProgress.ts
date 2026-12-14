import type { RunActivity } from './agentActivity';

export function runProgressLabel(activity?: RunActivity): string {
  if (!activity || activity.ended) return '正在准备本次任务';
  if (activity.phase === 'stopping') return '正在停止任务';
  if (activity.phase === 'waiting') return activity.detail || '等待你的确认';
  if (activity.phase === 'thinking' && activity.detail === '正在等待模型处理您的选择…') return activity.detail;
  const running = activity.entries.filter(entry => entry.kind !== 'phase' && entry.status === 'running');
  if (running.length) return running.length > 1 ? '正在执行 ' + running.length + ' 项操作' : running[0].label;
  if (activity.phase === 'responding') return '模型正在回复';
  if (activity.phase === 'thinking' && activity.entries.some(entry => entry.kind === 'tool' && entry.finishedAt)) {
    return '操作已结束，等待模型继续';
  }
  return activity.detail || '模型正在处理';
}
