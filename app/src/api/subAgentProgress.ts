import type { AgentOptions } from './agent';
import type { SubAgentTask } from './subAgents';
import { captureCommandEvidence, restoreCommandEvidence, type CommandEvidence } from './commandEvidence';
import { redactCredentialText } from './credentialRedaction';

const MAX_ACTIONS = 8;
export interface SubAgentAction {
  tool: string; target?: string; status: 'running' | 'completed' | 'failed' | 'interrupted';
  command?: CommandEvidence;
}
const clean = (value: string, limit: number) => redactCredentialText(value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')).slice(0, limit);

export function subAgentModelLabel(route: SubAgentTask['modelRoute']): string | undefined {
  return route && typeof route.providerId === 'string' && typeof route.model === 'string'
    && route.providerId.trim() && route.model.trim() ? clean(`${route.providerId} · ${route.model}`, 160) : undefined;
}

/** 恢复有界、脱敏动作，不持久化子任务指令、模型正文或任意文件内容。 */
export function restoreSubAgentActions(value: unknown): SubAgentAction[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-MAX_ACTIONS).flatMap(row => {
    if (!row || typeof row.tool !== 'string' || !['running', 'completed', 'failed', 'interrupted'].includes(row.status)) return [];
    const command = row.tool === 'exec_command' ? restoreCommandEvidence(row.command) : undefined;
    return [{ tool: clean(row.tool, 64), status: row.status as SubAgentAction['status'],
      target: typeof row.target === 'string' ? clean(row.target, 240) : undefined,
      command: command && { ...command, stdout: command.stdout?.slice(0, 1000), stderr: command.stderr?.slice(0, 500),
        truncated: command.truncated || (command.stdout?.length ?? 0) > 1000 || (command.stderr?.length ?? 0) > 500 } }];
  });
}

/** 只观察现有执行回调；观察器失败不改变执行结果、审批、停止或费用预算。 */
export function withSubAgentProgress(task: SubAgentTask, options: AgentOptions, notify: () => void): AgentOptions {
  const actions = new WeakMap<object, SubAgentAction>();
  const emit = () => { try { notify(); } catch { /* 展示回调失败不阻断工具执行。 */ } };
  return { ...options,
    onSubAgentStage: stage => { task.stage = stage; emit(); options.onSubAgentStage?.(stage); },
    onModelRequest: request => {
      if (request) {
        task.stage = 'model';
        task.modelRoute = { providerId: request.providerId, model: request.model };
        emit();
      }
      options.onModelRequest?.(request);
    },
    onToolStart: tool => {
      task.stage = task.stage === 'verifying' ? 'verifying' : 'tool';
      const action: SubAgentAction = { tool: clean(tool.name, 64), status: 'running',
        target: typeof tool.arguments.path === 'string' ? clean(tool.arguments.path, 240) : undefined,
        command: tool.name === 'exec_command' ? captureCommandEvidence(tool.arguments, task.workspacePath) : undefined };
      actions.set(tool, action);
      const previous = task.actions ?? [];
      task.omittedActions = (task.omittedActions ?? 0) + Math.max(0, previous.length + 1 - MAX_ACTIONS);
      task.actions = [...previous, action].slice(-MAX_ACTIONS); emit(); options.onToolStart?.(tool);
    },
    onToolCall: (tool, result) => {
      const action = actions.get(tool);
      if (action) {
        action.status = result.success ? 'completed' : 'failed';
        if (action.command) {
          const raw = result.result && typeof result.result === 'object' ? result.result as Record<string, unknown> : {};
          action.command = restoreSubAgentActions([{ ...action, command: { ...action.command, stdout: raw.stdout, stderr: raw.stderr,
            truncated: raw.truncated === true || raw.output_truncated === true } }])[0]?.command;
        }
        emit();
      }
      options.onToolCall?.(tool, result);
    },
  };
}
