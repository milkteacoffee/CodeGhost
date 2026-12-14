import { isStandaloneCredentialCandidate } from './credentialPatterns';
import { redactCredentialText } from './credentialRedaction';
import type { ToolCall, ToolResult } from './tools';
import type { SubAgentTask } from './subAgents';
import { captureCommandEvidence, restoreCommandEvidence } from './commandEvidence';

function shortText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  if (value.length > 16000) return '内容超过预览上限';
  const clean = redactCredentialText(value)
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .split(/(\s+)/).map(part => isStandaloneCredentialCandidate(part) ? '[REDACTED]' : part).join('')
    .replace(/\s+/g, ' ').trim();
  return clean.length > limit ? clean.slice(0, limit) + '…' : clean;
}

function preview(call: ToolCall): string {
  if (call.name === 'exec_command' && typeof call.arguments.cmd === 'string') {
    const args = Array.isArray(call.arguments.args)
      ? call.arguments.args.filter((value: unknown): value is string => typeof value === 'string') : [];
    return shortText([call.arguments.cmd, ...args].join(' '), 1400);
  }
  const path = shortText(call.arguments.path ?? call.arguments.file_path, 700);
  return call.name === 'git_diff' ? ['git diff', path].filter(Boolean).join(' · ') : path;
}

function resultSummary(call: ToolCall, outcome: ToolResult, started: boolean): string {
  if (call.name === 'exec_command' && Number.isInteger(outcome.result?.exit_code)) {
    return '退出码 ' + outcome.result.exit_code;
  }
  if (outcome.cache?.hit) return '复用本轮已有结果';
  if (outcome.success) return outcome.changed === false ? '文件内容未变化' : outcome.changed ? '文件已更新' : '操作已完成';
  return shortText(outcome.error, 320) || (started ? '操作未成功' : '执行前被阻止');
}

export function createIdeTrajectory(emit: (event: Record<string, unknown>) => void, workspace = '') {
  const running = new WeakMap<ToolCall, { id: number; startedAt: number }>();
  let sequence = 0;
  return {
    subagent(batchId: string, task: Readonly<SubAgentTask>) {
      emit({ type: 'notice', kind: 'subagent', message: '子代理 · ' + shortText(task.title, 160),
        batchId: shortText(batchId, 80), taskId: shortText(task.id, 80),
        title: shortText(task.title, 160), status: task.status,
        writes:Boolean(task.paths?.length),
        ...(task.startedAt ? { startedAt: task.startedAt } : {}),
        ...(task.endedAt ? { endedAt: task.endedAt } : {}),
        ...(task.result ? { tools: task.result.toolCalls, outputTokens: task.result.usage.outputTokens } : {}),
        summary: shortText(task.error || task.result?.text, 320) });
    },
    start(call: ToolCall) {
      const stepId = ++sequence;
      const startedAt = Date.now();
      running.set(call, { id:stepId, startedAt });
      emit({ type: 'activity', tool: call.name, stepId, startedAt, preview: preview(call),
        ...(call.name === 'exec_command' ? { commandEvidence:captureCommandEvidence(call.arguments, workspace) } : {}) });
    },
    finish(call: ToolCall, outcome: ToolResult) {
      const started = running.get(call);
      running.delete(call);
      emit({ type: 'tool', tool: call.name, stepId: started?.id ?? ++sequence,
        startedAt:started?.startedAt, finishedAt:Date.now(),
        ...(call.name === 'exec_command' ? { commandEvidence:restoreCommandEvidence({ ...captureCommandEvidence(call.arguments, workspace),
          sandboxed:outcome.result?.sandboxed,
          truncated:outcome.result?.truncated === true || outcome.result?.output_truncated === true }) } : {}),
        preview: preview(call), success: outcome.success, summary: resultSummary(call, outcome, started !== undefined) });
    },
  };
}
