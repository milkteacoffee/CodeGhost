import type { ChatMessage } from './chat';
import type { ToolDefinition } from './toolSchemas';
import { estimateConversationTokens } from './agentContextWindow';
import { getEffectiveProtocol, getProviderOverride, type ModelCapabilities, type ModelRouteTarget } from './providerConfig';
import { isReasoningProfile } from './modelReasoning';

const CHARS_PER_TOKEN = 4;
const VISION_MODEL_NAME = /(?:^|[-_])(?:vl|vision)(?:[-_]|$)/i;

export interface RequestNeeds {
  vision: boolean;
  audio?: boolean;
  tools: boolean;
  estimatedTokens: number;
}

export function describeRequestNeeds(messages: ChatMessage[], tools: ToolDefinition[]): RequestNeeds {
  const toolTokens = tools.length ? Math.ceil(JSON.stringify(tools).length / CHARS_PER_TOKEN) : 0;
  return {
    audio: messages.some(message => Array.isArray(message.content)
      && message.content.some(part => part.type === 'input_audio')),
    vision: messages.some(message => Array.isArray(message.content)
      && message.content.some(part => part.type === 'image_url')),
    tools: tools.length > 0 || messages.some(message => Boolean(message.toolExchange?.length)),
    estimatedTokens: estimateConversationTokens(messages) + toolTokens,
  };
}

export function getModelCapabilities(target: ModelRouteTarget): ModelCapabilities {
  const override = getProviderOverride(target.providerId);
  const capabilities: ModelCapabilities = VISION_MODEL_NAME.test(target.model) ? { vision: true } : {};
  for (const configured of [override.catalogCapabilities, override.modelCapabilities]) {
    const declaration = configured && Object.hasOwn(configured, target.model) ? configured[target.model] : undefined;
    if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) continue;
    if (isReasoningProfile(declaration.reasoning)) capabilities.reasoning = declaration.reasoning;
    if (typeof declaration.vision === 'boolean') { capabilities.vision = declaration.vision; }
    if (typeof declaration.audioInput === 'boolean') { capabilities.audioInput = declaration.audioInput; }
    if (typeof declaration.tools === 'boolean') { capabilities.tools = declaration.tools; }
    if (Number.isSafeInteger(declaration.contextTokens) && declaration.contextTokens! > 0) {
      capabilities.contextTokens = declaration.contextTokens;
    }
    for (const key of ['maxOutputTokens', 'thinkingBudgetTokens'] as const) {
      const amount = declaration[key];
      if (Number.isSafeInteger(amount) && amount! > 0 && amount! <= 1_000_000) {
        capabilities[key] = amount;
      }
    }
  }
  return capabilities;
}

export function capabilityMismatch(target: ModelRouteTarget, needs: RequestNeeds): string | undefined {
  const capabilities = getModelCapabilities(target);
  const reasons: string[] = [];
  if (needs.audio && !supportsDirectAudio(target)) { reasons.push('未明确支持音频输入或当前协议未接入音频；请先通过 ASR 转写'); }
  if (needs.vision && capabilities.vision === false) { reasons.push('明确不支持图片输入'); }
  if (needs.tools && capabilities.tools === false) { reasons.push('明确不支持工具调用'); }
  if (capabilities.contextTokens !== undefined && capabilities.contextTokens < needs.estimatedTokens) {
    reasons.push(`上下文窗口 ${capabilities.contextTokens} Token 小于本次输入估算 ${needs.estimatedTokens} Token`);
  }
  return reasons.length ? reasons.join('；') : undefined;
}

/** Opt-in automatic selection requires declarations for the exact request, including later rounds. */
export function declaredCapabilityMismatch(target: ModelRouteTarget, needs: RequestNeeds): string | undefined {
  const capabilities = getModelCapabilities(target);
  if (needs.tools && capabilities.tools !== true) return '未明确支持工具调用';
  if (needs.vision && capabilities.vision !== true) return '未明确支持图片输入';
  if (!Number.isFinite(needs.estimatedTokens) || needs.estimatedTokens < 0 || capabilities.contextTokens === undefined) return '上下文能力不明确';
  return capabilityMismatch(target, needs);
}

export function supportsDirectAudio(target: ModelRouteTarget): boolean {
  return getEffectiveProtocol(target.providerId) === 'openai' && getModelCapabilities(target).audioInput === true;
}
