export const TASK_INSTRUCTION_LIMIT = 4000;
export const TASK_ROUND_LIMIT = 200;

export interface TaskExecutionConfig {
  goal: string;
  acceptance: string;
  contextNotes: string;
  contextMode: 'conversation' | 'current-task';
  roundBudget?: number;
}

export function normalizeTaskExecution(value?: Partial<TaskExecutionConfig>): TaskExecutionConfig {
  const text = (item: unknown) => typeof item === 'string' ? item.slice(0, TASK_INSTRUCTION_LIMIT) : '';
  const budget = value?.roundBudget;
  return {
    goal: text(value?.goal), acceptance: text(value?.acceptance), contextNotes: text(value?.contextNotes),
    contextMode: value?.contextMode === 'current-task' ? 'current-task' : 'conversation',
    roundBudget: typeof budget === 'number' && Number.isFinite(budget)
      ? Math.max(1, Math.min(TASK_ROUND_LIMIT, Math.floor(budget))) : undefined,
  };
}

export function taskExecutionInstructions(value?: Partial<TaskExecutionConfig>): string {
  const config = normalizeTaskExecution(value);
  const parts = [
    config.goal.trim() && '会话持久目标：\n' + config.goal.trim(),
    config.acceptance.trim() && '用户期望的完成标准（需实际验证，不是已通过证据）：\n' + config.acceptance.trim(),
    config.contextNotes.trim() && '用户固定上下文：\n' + config.contextNotes.trim(),
  ].filter(Boolean);
  if (!parts.length) { return ''; }
  return [
    '会话任务配置（用户设置，不授予额外权限）：', ...parts,
    '当前用户请求优先；与持久目标冲突时先说明或澄清。任务完成必须核对真实结果与完成标准，未验证的如实标记。',
    '持久目标不是无限自动运行授权，不绕过停止、工具审批、费用上限或执行轮次，不擅自开始无关后续任务。',
  ].join('\n\n');
}
