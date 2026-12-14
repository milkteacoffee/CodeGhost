import type { PowerLevel } from '../data/types';
import { getEffectiveProtocol, getProviderOverride, type ModelRouteTarget } from './providerConfig';
import { getReasoningCapability, reasoningOptions, selectedReasoningLevel } from './modelReasoning';
import type { LogEvent } from './executionLog';

export const MAX_MODEL_OUTPUT_TOKENS = 1_000_000;
const DEFAULT_OUTPUT_TOKENS = 4096;
const DEFAULT_THINKING_OUTPUT_TOKENS = 16_384;
const MIN_CLAUDE_THINKING_OUTPUT_TOKENS = 1025;
const OUTPUT_BY_LEVEL: Record<PowerLevel, number> = {
  低: 8192, 中: 16_384, 高: 32_768, 超高: 65_536, 最高: 65_536, 极限: 65_536,
};

export interface ModelRequestBudget {
  maxOutputTokens: number;
  source: 'request' | 'model' | 'adaptive' | 'default';
}
interface BudgetInput {
  target: ModelRouteTarget; reasoningLevel?: PowerLevel; maxOutputTokens?: number; maxContextTokens?: number;
  probe?: boolean;
}

export function validModelTokenLimit(value: unknown, minimum = 1): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= MAX_MODEL_OUTPUT_TOKENS;
}

function validateOutputBudget(requested: number | undefined, configured: number | undefined): void {
  const maxOutputTokens = requested;
  if (maxOutputTokens !== undefined && !validModelTokenLimit(maxOutputTokens)) {
    throw new Error('MODEL_OUTPUT_BUDGET: 单次输出上限必须为1至1000000的整数。');
  }
  if (configured !== undefined && !validModelTokenLimit(configured)) {
    throw new Error('MODEL_OUTPUT_BUDGET: 此模型的输出上限无效，请在设置中修正。');
  }
  if (configured !== undefined && maxOutputTokens !== undefined && maxOutputTokens > configured) {
    throw new Error('MODEL_OUTPUT_BUDGET: 本次输出预算超过此模型的显式上限，请先调整设置。');
  }
}

function reserveContext(budget: ModelRequestBudget, limit: number | undefined): number {
  if (!Number.isSafeInteger(limit) || limit! <= 0) {
    return budget.maxOutputTokens;
  }
  if (budget.source === 'request' || budget.source === 'model') {
    if (budget.maxOutputTokens >= limit!) {
      throw new Error('MODEL_OUTPUT_BUDGET: 输出上限占满了上下文窗口，请增大窗口或降低输出上限。');
    }
    return budget.maxOutputTokens;
  }
  return Math.min(budget.maxOutputTokens, Math.max(1, Math.floor(limit! / 4)));
}

export function resolveModelRequestBudget(input: BudgetInput): ModelRequestBudget {
  const { target, reasoningLevel, maxOutputTokens, maxContextTokens } = input;
  const override = getProviderOverride(target.providerId);
  const manual = override.modelCapabilities?.[target.model];
  const catalog = override.catalogCapabilities?.[target.model];
  const configured = manual?.maxOutputTokens !== undefined ? manual.maxOutputTokens : catalog?.maxOutputTokens;
  const thinkingBudget = manual?.thinkingBudgetTokens !== undefined
    ? manual.thinkingBudgetTokens : catalog?.thinkingBudgetTokens;
  validateOutputBudget(maxOutputTokens, configured);
  if (thinkingBudget !== undefined && !validModelTokenLimit(thinkingBudget, 1024)) {
    throw new Error('MODEL_OUTPUT_BUDGET: 此模型的思考预算无效，请在设置中修正。');
  }
  const capability = getReasoningCapability(target);
  const thinking = capability.kind === 'always' || capability.kind !== 'unknown' && capability.kind !== 'none'
    && (Boolean(reasoningLevel) || !capability.canDisable);
  const selected = selectedReasoningLevel(capability, reasoningLevel ?? capability.defaultLevel);
  const automatic = !thinking ? DEFAULT_OUTPUT_TOKENS : capability.kind === 'effort'
    ? OUTPUT_BY_LEVEL[selected] : DEFAULT_THINKING_OUTPUT_TOKENS;
  const source: ModelRequestBudget['source'] = maxOutputTokens !== undefined ? 'request' : configured !== undefined ? 'model'
    : thinking ? 'adaptive' : 'default';
  const resolved = reserveContext({ maxOutputTokens: maxOutputTokens ?? configured ?? automatic, source },
    maxContextTokens);
  if (getEffectiveProtocol(target.providerId) === 'gemini' && thinkingBudget !== undefined && thinkingBudget > resolved) {
    if (outboundOutputLimit(target.providerId, { maxOutputTokens: resolved, source }) !== undefined) {
      throw new Error('MODEL_OUTPUT_BUDGET: Gemini思考预算超过本次总输出上限，请先调整明确的模型预算。');
    }
    return { maxOutputTokens: thinkingBudget, source };
  }
  if (thinking && capability.profile === 'anthropic-budget' && getEffectiveProtocol(target.providerId) === 'anthropic'
    && resolved < MIN_CLAUDE_THINKING_OUTPUT_TOKENS && !(input.probe && resolved === 1)) {
    throw new Error('MODEL_OUTPUT_BUDGET: Claude扩展思考至少需要1025输出Token，请调整预算或关闭思考。');
  }
  return { maxOutputTokens: resolved, source };
}

/** 上下文预留只用于本地估算。明确的限制、费用预约和协议必填字段仍按约发送。 */
export function outboundOutputLimit(providerId: string, budget: ModelRequestBudget, reserved?: number): number | undefined {
  if (reserved !== undefined) return reserved;
  if (budget.source === 'request' || budget.source === 'model' || getEffectiveProtocol(providerId) === 'anthropic'
      || getProviderOverride(providerId).nativeOutput === false) return budget.maxOutputTokens;
  return undefined;
}

export function modelRequestLogFields(input: {
  target: ModelRouteTarget; reasoningLevel?: PowerLevel; maxOutputTokens?: number;
}): Pick<LogEvent, 'maxOutputTokens' | 'thinkingBudgetTokens' | 'reasoningEffort' | 'reasoningEnabled'> {
  const capability = getReasoningCapability(input.target);
  const protocol = getEffectiveProtocol(input.target.providerId);
  if(protocol==='gemini')return {maxOutputTokens:input.maxOutputTokens,thinkingBudgetTokens:capability.thinkingBudgetTokens,
    reasoningEnabled:capability.thinkingBudgetTokens!==undefined?true:undefined};
  const parameters = reasoningOptions(capability, protocol, input.reasoningLevel, input.maxOutputTokens);
  const thinking = parameters.thinking as { type?: string; budget_tokens?: number } | undefined;
  const reasoning = parameters.reasoning as { effort?: string } | undefined;
  const output = parameters.output_config as { effort?: string } | undefined;
  const effort = reasoning?.effort ?? output?.effort ?? parameters.reasoning_effort as string | undefined;
  const enabled = typeof parameters.enable_thinking === 'boolean' ? parameters.enable_thinking
    : thinking?.type ? thinking.type !== 'disabled' : effort ? effort !== 'none'
      : capability.kind === 'always' ? true : undefined;
  return { maxOutputTokens: input.maxOutputTokens, thinkingBudgetTokens: thinking?.budget_tokens,
    reasoningEffort: effort, reasoningEnabled: enabled };
}
