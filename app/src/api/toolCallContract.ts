import { splitModelToolContent } from '../lib/modelToolContent';
import { maskModelTextLiterals } from '../lib/modelTextProtection';
import { ToolCallFormatError } from './toolFormatRecovery';

export const NON_NATIVE_TOOL_CALL_MESSAGE = '当前模型或中转站未返回标准工具调用，无法执行开发操作。请更换支持 function calling 的模型。';

/** 文本只用于诊断，绝不能从正文提取并执行工具。普通代码示例不判定为调用。 */
export function assertNativeToolCalls(text: string, nativeCount: number, requestedTools: number): void {
  if (!requestedTools || nativeCount) return;
  const suspected = /```(?:tool|tool_call|tool_calls|function_call)\b/i.test(text)
    || splitModelToolContent(text).segments.some(segment => segment.kind === 'tool')
    || /^\s*\{\s*"(?:tool_calls|function_call)"\s*:/m.test(maskModelTextLiterals(text));
  if (suspected) throw new ToolCallFormatError('NON_NATIVE_TOOL_CALL', NON_NATIVE_TOOL_CALL_MESSAGE);
}
