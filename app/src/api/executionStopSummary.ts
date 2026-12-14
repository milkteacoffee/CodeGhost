import type { ToolCall, ToolResult } from './tools';

export type ApprovalStopReason = 'rejected' | 'timeout' | 'hook';
const MAX_COMPLETED_ACTIONS = 8;
const MAX_ACTION_LABEL = 240;
const STOP_REASONS: Record<ApprovalStopReason, string> = {
  rejected: '你拒绝了待确认操作', timeout: '等待操作确认已超时，尚未获得授权', hook: '权限规则阻止了待执行操作',
};

/** 用已收到的工具回执交付中断进展，不用固定提示覆盖已有Markdown。 */
export function createExecutionStopSummary() {
  let completed = 0;
  const actions = new Set<string>();
  const label = (value: string) => value.replace(/[\r\n`]/g, ' ').slice(0, MAX_ACTION_LABEL);
  return {
    observe(call: ToolCall, result: ToolResult, description: string) {
      if (!result.success || result.result?.success === false || result.result?.incomplete === true
        || result.result?.cancelled === true || result.result?.exit_code != null && result.result.exit_code !== 0) return;
      if (call.name === 'update_plan' || call.name === 'update_plan_step') return;
      completed++;
      if (actions.size < MAX_COMPLETED_ACTIONS) actions.add(label(description));
    },
    render(stop: { reason: ApprovalStopReason; operation: string }, text: string): string {
      const progress = completed ? `工具回执已确认成功 ${completed} 项操作：\n\n`
        + [...actions].map(action => '- `' + action + '`').join('\n')
        + (completed > actions.size ? '\n\n完整执行记录可在本轮过程内展开查看。' : '')
        : '本轮尚无成功工具回执。';
      return `已停止本轮执行：${STOP_REASONS[stop.reason]}。\n\n${stop.reason === 'rejected' ? '被拒绝的操作未执行。' : '待授权的操作未执行。'}未执行的操作：\`${label(stop.operation)}\`。同批后续操作也未执行；此前已经完成的操作不会自动撤销。\n\n${progress}`
        + (text.trim() ? `\n\n### 暂停前的回复\n\n${text}` : '')
        + '\n\n任务尚未确认完成。继续时会保留以上记录；不会自动重试被拒绝的操作。';
    },
  };
}
