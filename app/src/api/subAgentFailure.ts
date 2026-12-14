import type { SubAgentTask } from './subAgents';
import { executionErrorSummary, type LogErrorCode } from './executionLog';

const FAILURE_LABELS: Partial<Record<LogErrorCode, string>> = {
  authentication: '模型鉴权失败，请检查子任务使用的模型连接',
  configuration: '模型配置与本次请求不兼容，请检查工具能力、输出预算与上下文窗口',
  model_missing: '子任务模型不可用，请检查模型列表',
  request_context: '子任务请求超过上下文限制，尚未完成',
  request_output: '子任务输出预算不被模型接受，尚未完成',
  request_reasoning: '子任务思考参数不被模型接受，尚未完成',
  request_tools: '子任务工具协议不被模型接受，尚未完成',
  request_parameter: '子任务请求参数不被模型接受，尚未完成',
  request_content: '子任务输入被模型拒绝，尚未完成',
  request: '子任务模型请求被拒绝，尚未完成',
  quota: '子任务模型余额不足，未自动切换付费路由',
  rate_limit: '子任务触发模型限流，未自动追加任务',
  budget: '子任务达到已有用量预算，未自动追加费用',
  permission: '子任务被权限策略阻止，请核对原有授权',
  timeout: '子任务请求超时，已有记录保留',
  network: '子任务模型连接失败，请检查网络',
  tls: '子任务安全连接失败，请检查证书与连接配置',
  stream: '子任务模型响应中断，不能视为完成',
  storage: '子任务存储不可用，不能确认结果已保存',
  conflict: '子任务候选发生冲突，未覆盖父工作区',
};

/** 仅返回固定分类文案；错误可能带密钥、模型正文或本机路径，禁止直接持久化。 */
export function subAgentFailureSummary(task: Pick<SubAgentTask, 'error' | 'result' | 'stopFailure'>): string {
  if (task.stopFailure) return '子任务停止尚未确认；隔离目录保留，禁止继续合并或清理';
  const error = task.error || task.result?.summaryFailure || '';
  if (/MODEL_OUTPUT_BUDGET\b/.test(error)) return '子任务输出预算与上下文窗口不兼容，请检查模型预算';
  const classified = FAILURE_LABELS[executionErrorSummary(error).errorCode];
  if (classified) return classified;
  const result = task.result;
  if (result?.budgetExhausted) return '子任务执行轮次已用完，不能视为完成';
  if (result?.rejectedCalls) return '子任务存在未获授权的工具调用，未完成';
  if (result?.verification?.status === 'failed') return '子任务验证未通过，不能回带为成功结果';
  if (result?.verification?.status === 'not-run') return '子任务改动尚未验证，未完成';
  if (result?.commandIncomplete) return '子任务仍有未恢复的命令执行失败';
  if (result?.editIncomplete) return '子任务仍有未恢复的文件编辑失败';
  if (result?.summaryFailure) return '子任务最终说明未生成，已有操作记录保留';
  if (result?.stalled) return '子任务连续调用失败，已停止继续尝试';
  if (result && !((result.successfulToolCalls ?? 0) > 0)) return '子任务缺少成功的工具执行证据，未完成';
  return '子任务未完成，请展开查看最近工具记录；失败状态保留';
}
