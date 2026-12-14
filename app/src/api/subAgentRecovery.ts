import type { SubAgentTask } from './subAgents';
import { executionErrorSummary } from './executionLog';

export const DEFAULT_SUB_AGENT_PARALLEL = 3;
export const DEFAULT_SUB_AGENT_WRITE_PARALLEL = 2;
export type SubAgentStage = 'queued' | 'isolating' | 'model' | 'tool' | 'verifying' | 'merging' | 'cleanup' | 'complete';
export const SUB_AGENT_STAGE_LABELS: Record<SubAgentStage, string> = {
  queued: '等待调度', isolating: '准备隔离候选', model: '等待模型结果', tool: '执行工具',
  verifying: '独立验证候选', merging: '核对版本并回带', cleanup: '归档候选并清理', complete: '本项已结束',
};

/** 恢复由真实副作用和停止回执决定；该建议不自动发起模型调用或重复写入。 */
export function subAgentRecovery(task: Readonly<SubAgentTask>) {
  if (task.status === 'completed') return { action: 'none', reason: '结果仍需主任务集成验证' };
  if (task.stopFailure || task.stopFailureSourceTaskId) return { action: 'wait-for-stop', reason: '停止未确认，禁止回带、重派或删除候选' };
  if (task.paths?.length || task.result?.mutated || task.isolationRecovery) return {
    action: 'inspect-candidate', reason: '写任务不能盲目重派；先检查隔离恢复记录、父目录当前版本和验证失败',
  };
  const category = executionErrorSummary(task.error || task.result?.summaryFailure || '').errorCode;
  if (task.status === 'cancelled' || task.status === 'blocked' || task.result?.budgetExhausted
    || ['budget', 'permission', 'authentication', 'quota'].includes(category)
    || /预算|授权|权限|凭据|配额|额度|取消|停止|401|403|429/.test(task.error || '')) {
    return { action: 'hold', reason: '保留取消、依赖、预算或授权失败，禁止自动追加请求' };
  }
  return { action: 'parent-read-only', reason: '主任务可在剩余预算和相同只读范围内接手；原失败继续保留，完成后独立核验' };
}
