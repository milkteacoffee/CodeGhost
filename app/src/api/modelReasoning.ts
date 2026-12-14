import type { PowerLevel } from '../data/types';
import { getEffectiveProtocol, getProviderOverride, type ModelProtocol, type ModelRouteTarget } from './providerConfig';

export const REASONING_PROFILES = {
  none: '不支持可调思考',
  always: '始终思考（不可关闭）',
  qwen: 'Qwen 思考开关（enable_thinking）',
  'deepseek-toggle': 'DeepSeek 思考开关（thinking.type）',
  'deepseek-effort': 'DeepSeek 低 / 高 / 最高',
  'openai-effort': 'OpenAI 低 / 中 / 高（不可关闭）',
  'openai-effort-toggle': 'OpenAI 低 / 中 / 高（可关闭）',
  'openai-xhigh': 'OpenAI 低 / 中 / 高 / 超高（可关闭）',
  'openai-xhigh-required': 'OpenAI Codex 低 / 中 / 高 / 超高（不可关闭）',
  'gemini-effort': 'Gemini 2.5 Pro 低 / 中 / 高（不可关闭）',
  'gemini-effort-toggle': 'Gemini 2.5 Flash 低 / 中 / 高（可关闭）',
  'anthropic-budget': 'Claude 扩展思考开关（随输出预算调整）',
  'anthropic-adaptive': 'Claude 自适应思考低 / 中 / 高',
  'anthropic-adaptive-max': 'Claude 自适应思考低 / 中 / 高 / 最高',
} as const;

export type ReasoningProfile = keyof typeof REASONING_PROFILES;
export interface ReasoningCapability {
  profile?: ReasoningProfile;
  kind: 'unknown' | 'none' | 'always' | 'toggle' | 'effort';
  levels: readonly PowerLevel[];
  canDisable: boolean;
  defaultLevel: PowerLevel;
  thinkingBudgetTokens?: number;
}

export function isReasoningProfile(value: unknown): value is ReasoningProfile {
  return typeof value === 'string' && Object.hasOwn(REASONING_PROFILES, value);
}

export function inferReasoningProfile(model: string): ReasoningProfile | undefined {
  const name = model.trim().toLowerCase().split('/').pop()!.replace(/\s+/g, '-');
  if (/^deepseek-(?:v4(?:\.1)?-(?:flash|pro)|flash)(?:[-.]|$)/.test(name)) return 'deepseek-effort';
  if (/^deepseek-v3\.[12](?:-|$)/.test(name)) return 'deepseek-toggle';
  if (/^qwen3.*(?:non-thinking|instruct)/.test(name) || /^qwen3.*coder/.test(name)) return 'none';
  if (/^qwen3.*thinking|^qwen3\.7-max-(?:preview|2026-05-17)$|^qwen3\.8-2\.4t-a95b$/.test(name)) return 'always';
  if (/^qwen3\.(?:5|6|7|8)-(?:max|plus|flash)(?:-|$)/.test(name)
    || /^qwen3-(?:235b-a22b|32b|30b-a3b|14b|8b|4b|1\.7b|0\.6b)$/.test(name)
    || /^qwen-(?:plus|flash)(?:-latest|-20\d{2}-\d{2}-\d{2})?$/.test(name)) return 'qwen';
  if (/^(?:o3|o3-mini|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/.test(name) || /^gpt-5(?:-mini|-nano)?$/.test(name)) return 'openai-effort';
  if (/^gpt-5\.(?:2|3)-codex(?:-\d{4}-\d{2}-\d{2})?$/.test(name)
    || /^gpt-5\.1-codex-max(?:-\d{4}-\d{2}-\d{2})?$/.test(name)) return 'openai-xhigh-required';
  if (/^(?:gpt-5-codex|gpt-5\.1-codex(?:-mini)?)(?:-\d{4}-\d{2}-\d{2})?$/.test(name)) return 'openai-effort';
  if (/^gpt-5\.1(?:-\d{4}-\d{2}-\d{2})?$/.test(name)) return 'openai-effort-toggle';
  if (/^gpt-5\.2(?:-\d{4}-\d{2}-\d{2})?$/.test(name)) return 'openai-xhigh';
  if (/^gemini-2\.5-pro(?:-|$)/.test(name)) return 'gemini-effort';
  if (/^gemini-2\.5-flash(?:-|$)/.test(name)) return 'gemini-effort-toggle';
  if (/^claude-(?:3-7-sonnet|(?:sonnet|opus|haiku)-4(?:[-.](?:1|5))?)(?:-\d{8})?$/.test(name)) return 'anthropic-budget';
  if (/^claude-opus-4[-.]6(?:-\d{8})?$/.test(name)) return 'anthropic-adaptive-max';
  if (/^claude-sonnet-4[-.]6(?:-\d{8})?$/.test(name)) return 'anthropic-adaptive';
  if (/^kimi-k2-thinking(?:-|$)|^minimax-m2(?:[.-]|$)/.test(name)) return 'always';
  return undefined;
}

export function reasoningCapability(model: string, protocol: ModelProtocol, declared?: unknown): ReasoningCapability {
  const profile = isReasoningProfile(declared) ? declared : inferReasoningProfile(model);
  const base = { profile, levels: [] as readonly PowerLevel[], canDisable: false, defaultLevel: '中' as PowerLevel };
  if (!profile) return { ...base, kind: 'unknown' };
  if (profile === 'none' || profile === 'always') return { ...base, kind: profile };
  // 原生Gemini使用明确的thinkingBudget或服务默认；不把兼容接口的effort字段套到原生模型。
  if(protocol==='gemini')return {...base,kind:'unknown'};
  if ((profile === 'qwen' && protocol !== 'openai')
    || (profile.startsWith('gemini-') && protocol !== 'openai')
    || (profile.startsWith('anthropic-') && protocol !== 'anthropic')
    || (profile.startsWith('openai-') && protocol === 'anthropic')) return { ...base, kind: 'unknown' };
  if (['qwen', 'deepseek-toggle', 'anthropic-budget'].includes(profile)) return { ...base, kind: 'toggle', canDisable: true };
  const levels: readonly PowerLevel[] = profile === 'deepseek-effort' ? ['低', '高', '最高']
    : profile.startsWith('openai-xhigh') ? ['低', '中', '高', '超高']
      : profile === 'anthropic-adaptive-max' ? ['低', '中', '高', '最高'] : ['低', '中', '高'];
  return { ...base, kind: 'effort',
    canDisable: !['openai-effort', 'openai-xhigh-required', 'gemini-effort'].includes(profile), levels,
    defaultLevel: profile === 'deepseek-effort' ? '高' : '中' };
}

export function getReasoningCapability(target: ModelRouteTarget): ReasoningCapability {
  const override = getProviderOverride(target.providerId);
  const declared = override.modelCapabilities?.[target.model]?.reasoning ?? override.catalogCapabilities?.[target.model]?.reasoning;
  const inferred = reasoningCapability(target.model, getEffectiveProtocol(target.providerId), declared);
  const level = override.modelCapabilities?.[target.model]?.reasoningLevel;
  const capability = level && inferred.levels.includes(level) ? { ...inferred, defaultLevel: level } : inferred;
  const manualBudget = override.modelCapabilities?.[target.model]?.thinkingBudgetTokens;
  const budget = manualBudget !== undefined ? manualBudget
    : override.catalogCapabilities?.[target.model]?.thinkingBudgetTokens;
  return Number.isSafeInteger(budget) && budget! >= 1024 && budget! <= 1_000_000
    ? { ...capability, thinkingBudgetTokens: budget } : capability;
}

export function selectedReasoningLevel(capability: ReasoningCapability, preferred: PowerLevel): PowerLevel {
  return capability.levels.includes(preferred) ? preferred : capability.defaultLevel;
}

export function reasoningGuidanceLevel(target: ModelRouteTarget, preferred?: PowerLevel): PowerLevel | undefined {
  const capability = getReasoningCapability(target);
  return capability.kind === 'effort' && (preferred || !capability.canDisable)
    ? selectedReasoningLevel(capability, preferred ?? capability.defaultLevel) : undefined;
}

export function reasoningLabel(capability: ReasoningCapability, enabled: boolean, preferred: PowerLevel): string {
  if (capability.kind === 'always') return '始终思考';
  if (capability.kind === 'none' || capability.kind === 'unknown') return '';
  if (!enabled && capability.canDisable) return '思考关闭';
  return capability.kind === 'effort' ? selectedReasoningLevel(capability, preferred) : '思考开启';
}

export function deepReasoningHint(draft: string, capability: ReasoningCapability, preferred?: PowerLevel): string | undefined {
  const deep = (level?: PowerLevel) => level === '高' || level === '超高' || level === '最高' || level === '极限';
  const requested = /(?:请(?:先)?|需要|务必|使用|开启|采用)\s*(?:深度|深入)(?:思考|推理)|^\s*深度(?:思考|推理)[：:]/u.test(draft);
  if (!requested && !deep(preferred)) return;
  if (capability.kind === 'unknown') return '当前模型的深度思考能力待确认。';
  if (capability.kind === 'always' || (capability.kind === 'toggle' && preferred)) return;
  if (capability.kind === 'effort' && (preferred || !capability.canDisable)
    && deep(selectedReasoningLevel(capability, preferred ?? capability.defaultLevel))) return;
  return '当前请求未启用深度思考。';
}

export function reasoningOptions(capability: ReasoningCapability, protocol: ModelProtocol, level?: PowerLevel, maxOutputTokens?: number): Record<string, unknown> {
  if (capability.kind === 'unknown' || capability.kind === 'none' || capability.kind === 'always') return {};
  const enabled = Boolean(level) || !capability.canDisable;
  const selected = selectedReasoningLevel(capability, level ?? capability.defaultLevel);
  const effort = ({ 低: 'low', 中: 'medium', 高: 'high', 超高: 'xhigh', 最高: 'max', 极限: 'max' } as const)[selected];
  if (capability.profile === 'qwen') return { enable_thinking: enabled };
  if (capability.profile === 'anthropic-budget') {
    if (!enabled || (maxOutputTokens !== undefined && maxOutputTokens <= 1024)) return { thinking: { type: 'disabled' } };
    const outputLimit = maxOutputTokens ?? 16_384;
    const automatic = Math.min(32_768, Math.max(1024, Math.floor(outputLimit / 2)));
    return { thinking: { type: 'enabled',
      budget_tokens: Math.min(capability.thinkingBudgetTokens ?? automatic, outputLimit - 1) } };
  }
  if (capability.profile?.startsWith('anthropic-adaptive')) return enabled
    ? { thinking: { type: 'adaptive' }, output_config: { effort } } : { thinking: { type: 'disabled' } };
  if (capability.profile?.startsWith('deepseek-')) {
    if (protocol === 'responses') return { reasoning: { effort: enabled ? capability.kind === 'effort' ? effort : 'high' : 'none' } };
    return { thinking: { type: enabled ? 'enabled' : 'disabled' },
      ...(enabled && capability.kind === 'effort' ? protocol === 'anthropic' ? { output_config: { effort } } : { reasoning_effort: effort } : {}) };
  }
  return protocol === 'responses' ? { reasoning: { effort: enabled ? effort : 'none' } } : { reasoning_effort: enabled ? effort : 'none' };
}

export function anthropicReasoningHeaders(model: string, thinking: boolean,
  tools: boolean): Record<string, string> {
  const name = model.trim().toLowerCase().split('/').pop() ?? '';
  return thinking && tools && /^claude-(?:sonnet|opus)-4(?:[-.](?:1|5))?(?:-\d{8})?$/.test(name)
    ? { 'anthropic-beta': 'interleaved-thinking-2025-05-14' } : {};
}
