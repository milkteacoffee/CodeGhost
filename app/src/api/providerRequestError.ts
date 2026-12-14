export type ProviderRequestIssue = 'request_context' | 'request_output' | 'request_reasoning'
  | 'request_tools' | 'request_parameter' | 'request_content';

export function providerRequestIssue(message: string): ProviderRequestIssue | undefined {
  if (!/(?:API_|HTTP[\s_:]*)(?:400|413|422)\b/i.test(message)) return undefined;
  if (/context[_ .-]?(?:length|window)|maximum context|too many (?:input )?tokens|input.{0,30}(?:too long|token limit)|上下文.{0,20}(?:超|限制)/i.test(message)) return 'request_context';
  if (/(?:max[_ .-]?(?:completion[_ .-]?)?tokens|output[_ .-]tokens).{0,100}(?:exceed|range|limit|maximum|between|must|invalid|unsupported)|(?:invalid|unsupported|exceed).{0,60}max[_ .-]?(?:completion[_ .-]?)?tokens/i.test(message)) return 'request_output';
  if (/reasoning[_ .-]content|reasoning[_ .-]effort|thinking(?:[_ .-]budget|[ ._-]type)?|enable_thinking/i.test(message)) return 'request_reasoning';
  if (/tool[_ .-]call|tool_call_id|tool_use|tool_result|function[_ .-](?:call|arguments)/i.test(message)) return 'request_tools';
  if (/unsupported|unknown|unrecognized|invalid.{0,20}param|not supported|参数/i.test(message)) return 'request_parameter';
  if (/messages?\[|message.{0,30}(?:role|content)|invalid.{0,20}(?:content|image|audio)/i.test(message)) return 'request_content';
  return undefined;
}

export function providerRequestAdvice(issue?: ProviderRequestIssue): string {
  switch (issue) {
    case 'request_context': return '上游拒绝了上下文长度；请核对真实模型窗口，确认后压缩会话。平台未自动删历史或改模型。';
    case 'request_output': return '上游拒绝了输出预算；请按此模型的真实上限调整单次输出配置。';
    case 'request_reasoning': return '上游拒绝了思考参数或原生思考回放；请核对该中转模型的协议与能力配置。';
    case 'request_tools': return '上游拒绝了工具调用历史或工具格式；请保留本次详情，勿用反复重发代替修复。';
    case 'request_parameter': return '上游不接受某项请求参数；请按详情核对模型与接口协议。';
    case 'request_content': return '上游拒绝了消息或附件格式；请保留详情并核对模型输入能力。';
    default: return '上游拒绝了请求格式或参数，尚不能仅凭状态码确定原因。请保留接口原始详情；这不是本地沙箱拒绝。';
  }
}
