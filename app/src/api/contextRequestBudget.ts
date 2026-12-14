import { contextUsageTotal, measureContextUsage, type ContextUsage } from './contextUsage';
import { calibratedContextRatio, calibratedContextRejection, calibratedContextInputBudget, type ContextTarget } from './contextCalibration';
import { markExecutionFailure } from './executionFailure';
import type { ChatMessage } from './chat';
import type { ToolDefinition } from './toolSchemas';

/** 在语言增强和协议回放投影后计量，供预检与界面保存同一快照。 */
export function measureRequestContext(messages: readonly ChatMessage[], tools: readonly ToolDefinition[],
  target: ContextTarget, sessionId?: string): ContextUsage {
  const rejection = calibratedContextRejection(sessionId, target);
  const recoveryInputBudget = calibratedContextInputBudget(sessionId, target);
  return { ...measureContextUsage(messages, tools, target),
    ...(rejection ? { rejection } : {}),
    ...(recoveryInputBudget ? { recoveryInputBudget } : {}),
    calibration: calibratedContextRatio(sessionId, target), observedAt: Date.now() };
}

/** 输出预算也占窗口；本地拒绝发生在费用预约和网络发送之前，不触发供应商重试。 */
export function assertRequestContextFits(usage: ContextUsage, maxContextTokens: number | undefined,
  maxOutputTokens: number): void {
  if (!Number.isSafeInteger(maxContextTokens) || maxContextTokens! <= 0) return;
  const input = contextUsageTotal(usage);
  if (input + maxOutputTokens > maxContextTokens!) {
    throw markExecutionFailure(new Error(`CONTEXT_INPUT_BUDGET: 预计请求输入 ${input} Token，回复预留 ${maxOutputTokens} Token，`
      + `合计超过配置窗口 ${maxContextTokens} Token。请压缩会话或核对模型的真实窗口；本次未发送至供应商。`), 'configuration');
  }
}

/** 将实际输入预算换回原始消息预算，提前为工具定义、语言增强及供应商校准腾位。 */
export function contextMessageWindowLimit(limit: number, outputReserve: number, extraTokens: number,
  ratio: number): number {
  return Math.max(1, Math.floor((limit - outputReserve) / ratio) - extraTokens + outputReserve);
}
