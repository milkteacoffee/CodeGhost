export const MAX_TOOL_FORMAT_REPAIRS = 3;
export type ToolFormatRecoveryEvent = { phase: 'correcting' | 'finished'; attempt: number; maxAttempts: number };

/** 仅协议解析器创建此异常；工具执行、观察回调和审批错误不得触发格式重试。 */
export class ToolCallFormatError extends Error {
  readonly code: 'NON_NATIVE_TOOL_CALL' | 'STREAM_INVALID_TOOL_CALL';
  constructor(code: 'NON_NATIVE_TOOL_CALL' | 'STREAM_INVALID_TOOL_CALL', detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'ToolCallFormatError';
    this.code = code;
  }
}

/** 一个任务共享三次修正额度；不解析或执行模型正文中的工具标记。 */
export function createToolFormatRecovery() {
  let attempt = 0;
  return {
    recover(error: unknown, signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (!(error instanceof ToolCallFormatError)) return;
      if (attempt >= MAX_TOOL_FORMAT_REPAIRS) {
        throw new Error(`TOOL_FORMAT_RECOVERY_EXHAUSTED: 工具格式自动修正 ${attempt} 次仍未成功。${error.message}`, { cause: error });
      }
      attempt++;
      return { event: { phase: 'correcting', attempt, maxAttempts: MAX_TOOL_FORMAT_REPAIRS } as ToolFormatRecoveryEvent,
        prompt: `工具格式修正 ${attempt}/${MAX_TOOL_FORMAT_REPAIRS}：上一响应未通过原生工具协议校验（${error.code}），该响应内没有执行任何工具。请从现有进度续接，使用接口原生 tool_calls/tool_use/function_call，参数必须是完整 JSON 对象，名称和标识须有效且不重复。不要在正文或思考中输出 XML/DSML/工具代码块。已完成操作和历史工具结果仍有效，不要重做；审批、预算和权限不变。` };
    },
  };
}
