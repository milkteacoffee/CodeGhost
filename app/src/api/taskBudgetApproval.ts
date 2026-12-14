import type { ApprovalRequest, AgentOptions } from './agentTypes';
import type { TaskBudgetDecision, TaskBudgetNotice } from './taskUsageBudget';
export const TASK_BUDGET_APPROVAL_TOOL = 'task_budget_continue';

function budgetAmount(value: number, digits: number): string {
  return value > 0 && value < 10 ** -digits ? String(value) : value.toFixed(digits);
}

export function taskBudgetApprovalRequest(notice: TaskBudgetNotice): ApprovalRequest {
  const amounts = [notice.spent, notice.limit, notice.increment, notice.requested === undefined ? 0 : notice.requested];
  if (amounts.some(value => !Number.isFinite(value) || value < 0) || !Number.isSafeInteger(notice.unpriced) || notice.unpriced < 0) {
    throw new Error('任务花费确认数据无效，已停止请求。');
  }
  const usage = `${notice.requested === undefined ? '本机已记录花费' : '本机已占用额度'} ¥${budgetAmount(notice.spent, 4)} / 当前额度 ¥${budgetAmount(notice.limit, 4)}`
    + (notice.requested === undefined ? '' : `；本次预占 ¥${budgetAmount(notice.requested, 6)}（估算，不是实际扣费）`);
  const continuation = notice.increment === 0
    ? '本次任务额度为 ¥0，每次模型请求需要单独确认；本次只允许下一次请求，重试或探活也需要另行确认。'
    : `确认后追加 ¥${notice.increment} 额度，从当前位置继续，不重放已执行的工具。`;
  const unpriced = notice.unpriced > 0 ? `另有 ${notice.unpriced} 次请求未定价，未计入上述金额。` : '';
  return {
    tool: { name: TASK_BUDGET_APPROVAL_TOOL, arguments: {} }, highRisk: true,
    summary: `任务花费确认（${usage}）。${continuation}${unpriced}`
      + '每天、每月花费上限仍然有效；此确认不授予文件写入或命令权限，也不保证实际费用硬封顶。',
  };
}

export function createTaskBudgetApproval(onApprovalRequest?: AgentOptions['onApprovalRequest']): TaskBudgetDecision | undefined {
  return onApprovalRequest
    ? async notice => (await onApprovalRequest(taskBudgetApprovalRequest(notice))) === 'approve'
    : undefined;
}
