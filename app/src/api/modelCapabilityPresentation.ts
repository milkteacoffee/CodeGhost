import type { ModelCapabilities } from './providerConfigStore';
import { inferReasoningProfile } from './modelReasoning';
import { MODEL_OUTPUT_LABELS, type ModelOutputType } from './modelOutputTypes';

type CapabilitySource = 'user' | 'catalog' | 'reference' | 'name' | 'unknown';
export interface ModelCapabilityPresentation {
  flash?: boolean;
  reasoning?: boolean;
  vision?: boolean;
  visionSource: CapabilitySource;
  contextTokens?: number;
  contextSource: CapabilitySource;
  outputType: ModelOutputType;
  outputTypes: readonly ModelOutputType[];
  outputLabel: string;
}

// UI参考，不写回配置，不作为自动路由的已声明能力。2026-11-26核对官方资料：
// https://developers.openai.com/api/docs/models/gpt-4o
// https://developers.openai.com/api/docs/models/gpt-6.1-sol
// https://platform.claude.com/docs/en/models/overview
// https://www.anthropic.com/news/claude-3-5-sonnet
// https://developers.openai.com/api/docs/models/gpt-4o-mini
// https://developers.openai.com/api/docs/models/gpt-3.5-turbo （历史能力参考，不代表仍可连接）
const REFERENCES: Record<string, Pick<ModelCapabilities, 'vision' | 'contextTokens'>> = {
  'gpt-4o': { vision: true, contextTokens: 128_000 },
  'gpt-4o-mini': { vision: true, contextTokens: 128_000 },
  'gpt-3.5-turbo': { vision: false, contextTokens: 16_385 },
  'claude-3.5-sonnet': { vision: true, contextTokens: 200_000 },
  'claude-3-5-sonnet': { vision: true, contextTokens: 200_000 },
  'gpt-6.1-sol': { vision: true, contextTokens: 1_050_000 },
  'claude-fable-5-2': { vision: true, contextTokens: 1_000_000 },
  'claude-opus-5-5': { vision: true, contextTokens: 1_000_000 },
  'claude-sonnet-5-5': { vision: true, contextTokens: 1_000_000 },
  'claude-haiku-5-5': { vision: true, contextTokens: 1_000_000 },
};
const SOURCE_LABELS: Record<CapabilitySource, string> = {
  user: '用户设置', catalog: '供应商目录声明', reference: '官方模型参考，中转站实际支持情况仍需确认',
  name: '模型名称推断，尚未验证', unknown: '尚未声明',
};
export const capabilitySourceLabel = (source: CapabilitySource) => SOURCE_LABELS[source];

/** 输出文字不等于只接收文字；显式用户设置始终覆盖目录及内置参考。 */
export function modelCapabilityPresentation(model: string, user: ModelCapabilities = {}, catalog: ModelCapabilities = {},
  output: { type: ModelOutputType; label: string; types?: readonly ModelOutputType[] } = { type: 'text', label: '文本' }): ModelCapabilityPresentation {
  const id = model.toLowerCase().replace(/^(?:openai|anthropic)\//, '');
  const reference = Object.hasOwn(REFERENCES, id) ? REFERENCES[id] : undefined;
  const inferred = /(?:^|[-_])(?:vl|vision)(?:[-_]|$)/i.test(model);
  const types = output.types ?? [output.type];
  const outputLabel = types.filter(type => type !== 'text').map(type => type === 'image' ? '图片生成' : MODEL_OUTPUT_LABELS[type]).join(' / ') || output.label;
  const reasoning = user.reasoning ?? catalog.reasoning ?? inferReasoningProfile(model);
  const result: ModelCapabilityPresentation = { outputType: output.type, outputTypes: types, outputLabel,
    flash: user.flash ?? catalog.flash ?? (/(?:^|[/_ -])flash(?:$|[-._ ])/i.test(model) || undefined),
    reasoning: reasoning ? reasoning !== 'none' : undefined,
    vision: reference?.vision ?? (inferred ? true : undefined), visionSource: reference ? 'reference' : inferred ? 'name' : 'unknown',
    contextTokens: reference?.contextTokens, contextSource: reference?.contextTokens ? 'reference' : 'unknown' };
  for (const [source, declaration] of [['catalog', catalog], ['user', user]] as const) {
    if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) continue;
    if (typeof declaration.vision === 'boolean') { result.vision = declaration.vision; result.visionSource = source; }
    if (Number.isSafeInteger(declaration.contextTokens) && declaration.contextTokens! > 0) {
      result.contextTokens = declaration.contextTokens; result.contextSource = source;
    }
  }
  return result;
}

export function formatModelContext(tokens: number): string {
  if (!Number.isSafeInteger(tokens) || tokens <= 0) return '';
  return tokens >= 1_000_000 ? `${Number((tokens / 1_000_000).toFixed(2))}M`
    : tokens >= 1_000 ? `${Number((tokens / 1_000).toFixed(2))}K` : String(tokens);
}

export function modelInputDescription(value: ModelCapabilityPresentation): string {
  if (value.outputType !== 'text') return `当前模型用途：${value.outputLabel}；生成与图片输入是不同能力`;
  return value.vision === true ? '当前模型能力：支持文本与图片输入'
    : value.vision === false ? '当前模型能力：不支持图片输入' : '当前模型能力：图片输入尚未确认，可在模型设置中声明';
}
