import { activityToolLabel, toolActivity, type ActivityEntry, type RunActivity } from '../api/agentActivity';
import type { Turn } from './protocol';

const PHASES = { starting:'thinking', thinking:'thinking', responding:'responding', tool:'running', approval:'waiting',
  stopping:'stopping', stopped:'stopped', attention:'attention', done:'done', error:'error' } as const;

/** 将已有IDE记录投影给PC过程组件；无计时/命令证据的旧记录保持未知。 */
export function turnActivity(turn: Turn, running: boolean): RunActivity {
  const active = running && !['done', 'error', 'stopped', 'attention'].includes(turn.phase ?? '');
  const entries: ActivityEntry[] = turn.tools.map((item, index) => ({
    id:index + 1, kind:item.kind ?? 'tool', tool:item.kind === 'subagent' ? undefined : item.name,
    taskKey:item.kind === 'subagent' ? item.id : undefined,
    subAgentWrites:item.subAgentWrites,
    label:item.kind === 'subagent' ? item.name : activityToolLabel({name:item.name,arguments:{}}),
    phase:toolActivity({name:item.name,arguments:{}}).phase,
    file:item.name === 'exec_command' ? undefined : item.preview || undefined,
    status:item.taskStatus ? !active && ['running','pending'].includes(item.taskStatus) ? 'interrupted' : item.taskStatus
      : item.success === undefined ? active ? 'running' : 'interrupted' : item.success ? 'completed' : 'failed',
    startedAt:item.startedAt ?? 0, finishedAt:item.finishedAt, timingKnown:item.startedAt !== undefined,
    summary:item.name === 'exec_command' && !item.commandEvidence ? [item.preview,item.summary].filter(Boolean).join(' · ') || undefined : item.summary || undefined,
    commandEvidence:item.commandEvidence,
  }));
  const pending = entries.findLast(item => item.kind === 'tool' && item.status === 'running');
  const executing = active && turn.phase !== 'approval' && turn.phase !== 'stopping' ? pending : undefined;
  const phase = executing ? executing.phase : PHASES[turn.phase ?? (active ? 'starting' : 'attention')];
  const detail = turn.phase === 'stopping' ? '正在停止任务' : turn.phase === 'stopped' ? '本轮已停止'
    : turn.phase === 'attention' ? '执行结束，结果待核对' : turn.phase === 'approval' ? '等待你的确认'
    : executing ? toolActivity({name:executing.tool!,arguments:{}}).detail
    : turn.phase === 'starting' ? '正在等待模型响应' : turn.phase === 'responding' ? '正在生成回复' : '正在分析与处理';
  return { runId:turn.id, workspacePath:turn.workspacePath ?? '', ended:!active, phase, detail,
    startedAt:turn.startedAt ?? 0, updatedAt:turn.finishedAt ?? turn.startedAt ?? 0, finishedAt:turn.finishedAt,
    timingKnown:turn.startedAt !== undefined && (active || turn.finishedAt !== undefined),
    entries, omittedEntries:0, completedTools:entries.filter(item => item.kind === 'tool' && (item.status === 'completed' || item.status === 'failed')).length,
    failedTools:entries.filter(item => item.status === 'failed').length, blockedTools:0 };
}
