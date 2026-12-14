import { chatContentToText, type ChatMessage } from './chat';
import type { AgentOptions } from './agentTypes';

type ExecutionContext = Pick<AgentOptions, 'isSubAgent' | 'readOnlySubAgent' | 'isolatedSubAgent'
  | 'workspacePath' | 'subAgentPaths' | 'subAgentDepth' | 'maxIterations' | 'reasoningLevel'>;

export function withSubAgentExecutionContext(messages: ChatMessage[], options: ExecutionContext,
  allowedTools: readonly string[]): ChatMessage[] {
  if (!options.isSubAgent) return messages;
  const contract = JSON.stringify({ workspacePath: options.workspacePath || '', allowedTools,
    paths: options.subAgentPaths || [], depth: options.subAgentDepth || 0,
    maxIterations: options.maxIterations, readOnly: Boolean(options.readOnlySubAgent),
    isolated: Boolean(options.isolatedSubAgent), reasoningLevel: options.reasoningLevel ?? 'model-default' }).replace(/</g, '\\u003c');
  const guidance = `当前子任务以最后一份执行合同为准；父级上下文中的工具示例不是本任务的授权清单。
<subagent_execution_contract>
${contract}
</subagent_execution_contract>
只能调用合同 allowedTools 中且本轮定义已提供的工具。通用流程提到但未授权的环境探测、目录遍历、命令或计划工具不能调用；缺少必要能力就说明缺口，不试探越权。
思考参数以本子任务合同与实际模型请求为准，不继承父级描述中的主模型思考档位或协调职责；轻量资料任务只回传必要结论、来源和不确定性，不输出长篇计划或原始日志。
只读任务以实际读取及子任务返回的证据核对结果，不需要执行命令来证明只读检查完成；只在当前工具清单含 dispatch_subagents 时派发子任务。
写任务只能修改 paths。独立 Worktree 是父工作区基线快照，看不到兄弟任务尚未回带的改动。先读取已有验证接口，选择该项目实际支持的本任务范围检查；不能猜测参数、伪造验证或改弱断言。
需要兄弟改动的全量集成验证由父任务在全部回带后执行，不把兄弟未合并导致的失败当成本任务修复目标。若没有可独立通过的真实检查，应如实报告未验证，不得把失败改称通过。
请求总预算和本任务 maxIterations 不变，必须留出最终总结；已具备信息的精确编辑与后续验证可以同轮按顺序调用，不要重复环境探测。`;
  const systemIndex = messages.findIndex(message => message.role === 'system');
  if (systemIndex < 0) return [{ role: 'system', content: guidance }, ...messages];
  return messages.map((message, index) => index === systemIndex
    ? { ...message, content: `${chatContentToText(message.content)}\n\n${guidance}` } : message);
}
