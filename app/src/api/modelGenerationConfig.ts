import { getProviderOverride } from './providerConfigStore';
import type { ModelOutputType } from './modelOutputTypes';
import { providerGenerationDraft, generationConnectionUrl } from './generation/connections';
import { GENERATION_PRESETS, validateGenerationEndpoint } from './generation/registry';
import { generationProtocols } from './generation/protocols';
import type { GenerationEndpoint, GenerationShape } from './generation/types';
import { knownNativeModelOutputTypes } from './modelOutputTypes';

export interface ModelGenerationDraft {
  endpoint: GenerationEndpoint;
  custom: string;
  automaticUrl: boolean;
}

export function inferredGenerationShape(model: string, kind: Exclude<ModelOutputType, 'text'>, baseUrl: string): GenerationShape {
  let host = '';
  try { host = new URL(baseUrl).hostname; } catch { return 'custom'; }
  const name = model.toLowerCase();
  if (host === 'openrouter.ai' && kind === 'image') return 'openrouter-image';
  if (/^dashscope(?:-intl|-us)?\.aliyuncs\.com$/.test(host)) {
    return kind === 'video' ? 'qwen-video' : kind === 'audio-speech' ? 'qwen-speech' : kind === 'image' ? 'qwen-wanx' : 'custom';
  }
  if (host === 'generativelanguage.googleapis.com' && kind === 'image') return /(?:^|\/)imagen-/.test(name) ? 'gemini-image' : 'gemini-content-image';
  if (kind === 'image' && knownNativeModelOutputTypes(model)) return 'openai-chat-image';
  if (/\.volces\.com$/.test(host) && kind === 'image') return 'volc-visual';
  if (kind === 'image') return 'openai-images';
  if (kind === 'audio-speech' && /(?:^|\/)(?:gpt-4o-mini-tts|tts-1(?:-hd)?)$/.test(name)) return 'openai-speech';
  return 'custom';
}

export function modelGenerationDraft(providerId: string, model: string, kind: Exclude<ModelOutputType, 'text'>,
  baseUrl: string, endpoints: GenerationEndpoint[], insecureHttpOrigin = getProviderOverride(providerId).insecureHttpOrigin): ModelGenerationDraft {
  const matches = endpoints.filter(endpoint => endpoint.providerId === providerId && endpoint.models.includes(model)
    && (endpoint.kind === kind || (kind === 'image' && endpoint.kind === 'image-edit')));
  if (matches.length > 1) throw new Error('此模型绑定多个生成协议，请先在兼容配置中保留一个，不能自动选择付费路由');
  const existing = matches[0];
  const shape = existing?.shape ?? inferredGenerationShape(model, kind, baseUrl);
  const template = GENERATION_PRESETS.find(endpoint => endpoint.shape === shape && endpoint.models.includes(model));
  const endpoint = existing ? structuredClone(existing) : { ...providerGenerationDraft({ providerId, model, kind }, []),
    ...structuredClone(template ?? {}), id: 'model-' + crypto.randomUUID(), providerId,
    kind, shape, models: [model], enabled: shape !== 'custom', verified: false as const };
  if (!existing) {
    endpoint.baseUrl = generationConnectionUrl(baseUrl, shape, insecureHttpOrigin);
    endpoint.insecureHttpOrigin = insecureHttpOrigin;
    endpoint.label = model.slice(0, 100);
  }
  if (existing && existing.models.length > 1) endpoint.id = 'model-' + crypto.randomUUID();
  endpoint.models = [model];
  return { endpoint, custom: endpoint.custom ? JSON.stringify(endpoint.custom, null, 2) : '', automaticUrl: !existing };
}

export function mergeModelGenerationEndpoints(input: { providerId: string; models: string[];
  outputType: (model: string) => ModelOutputType; baseUrl: string; insecureHttpOrigin?: string;
  drafts: Record<string, ModelGenerationDraft>; endpoints: GenerationEndpoint[]; nativeModels?: string[] }): GenerationEndpoint[] {
  const selected = new Set(input.models);
  const native = new Set(input.nativeModels ?? []);
  const next = input.endpoints.flatMap(endpoint => {
    if (endpoint.managedByModel) return [];
    if (endpoint.providerId !== input.providerId || endpoint.kind === 'audio-transcription') return [endpoint];
    const models = endpoint.models.filter(model => !selected.has(model) || native.has(model));
    return models.length ? [{ ...endpoint, models }] : [];
  });
  for (const model of input.models) {
    if (native.has(model)) continue;
    const kind = input.outputType(model);
    if (kind === 'text') continue;
    const draft = input.drafts[model] ?? modelGenerationDraft(input.providerId, model, kind, input.baseUrl, input.endpoints, input.insecureHttpOrigin);
    const endpoint = { ...draft.endpoint, providerId: input.providerId, models: [model],
      insecureHttpOrigin: input.insecureHttpOrigin,
      kind: kind === 'image' && draft.endpoint.kind === 'image-edit' ? 'image-edit' as const : kind,
      baseUrl: draft.automaticUrl ? generationConnectionUrl(input.baseUrl, draft.endpoint.shape, input.insecureHttpOrigin) : draft.endpoint.baseUrl,
      custom: draft.endpoint.shape === 'custom' && draft.custom.trim() ? JSON.parse(draft.custom) : undefined };
    if (!generationProtocols(kind).some(protocol => protocol.shape === endpoint.shape)) throw new Error(model + ' 的协议与输出类型不匹配');
    next.push(validateGenerationEndpoint(endpoint));
  }
  if (next.length > 32) throw new Error('生成端点最多 32 个，请先清理不用的配置');
  return next;
}

export function resolveGenerationPricing(endpoint: GenerationEndpoint, model: string): GenerationEndpoint {
  const pricing = endpoint.providerId ? getProviderOverride(endpoint.providerId).pricing?.[model] : undefined;
  const media = pricing && Object.hasOwn(pricing, 'media') ? pricing.media : endpoint.pricing;
  const selected = pricing?.billingMode;
  const mediaPricing = selected === 'request' && pricing?.requestPrice !== undefined
    ? { amount: pricing.requestPrice, currency: 'CNY' as const, unit: 'artifact' as const, multiplier: pricing.multiplier ?? 1 }
    : selected === 'tokens' ? undefined : media ? { ...media, multiplier: pricing?.multiplier ?? media.multiplier ?? 1 } : undefined;
  return { ...endpoint, pricing: mediaPricing, modelPricing: pricing ? { ...pricing, media: pricing.media ? { ...pricing.media } : pricing.media } : undefined };
}

export function estimateMediaCost(pricing: GenerationEndpoint['pricing'], quantity: number | undefined): number | undefined {
  if (!pricing || quantity === undefined || !Number.isFinite(quantity) || quantity < 0) return undefined;
  const multiplier = pricing.multiplier ?? 1;
  if (!Number.isFinite(pricing.amount) || pricing.amount < 0 || !Number.isFinite(multiplier) || multiplier <= 0) return undefined;
  const cost = pricing.amount * quantity * multiplier;
  return Number.isFinite(cost) ? Math.round(cost * 1e6) / 1e6 : undefined;
}
