import { getProviderOverride, type ModelCapabilities } from './providerConfigStore';
import { getGenerationEndpoints } from './generation/registry';
import type { GenerationEndpoint } from './generation/types';
import { imageOnlyModelNotice } from './generation/protocols';
import { declaredModelOutputTypes, knownNativeModelOutputTypes, knownModelOutputType, MODEL_OUTPUT_LABELS, type ModelOutputType } from './modelOutputTypes';

export function readModelGenerationEndpoints(): GenerationEndpoint[] {
  try { return getGenerationEndpoints(); } catch { return []; }
}

export function modelOutputProfile(providerId: string, model: string, options: {
  capabilities?: Record<string, ModelCapabilities>; catalog?: Record<string, ModelCapabilities>; endpoints?: GenerationEndpoint[];
} = {}) {
  const override = options.capabilities && options.catalog ? {} : getProviderOverride(providerId);
  const declared = declaredModelOutputTypes(model, (options.capabilities ?? override.modelCapabilities)?.[model],
    (options.catalog ?? override.catalogCapabilities)?.[model]);
  const endpoints = declared ? [] : options.endpoints ?? readModelGenerationEndpoints();
  const boundTypes = [...new Set(endpoints.filter(endpoint => endpoint.providerId === providerId && endpoint.models.includes(model)
    && endpoint.kind !== 'audio-transcription').map(endpoint => endpoint.kind === 'image-edit' ? 'image' : endpoint.kind as ModelOutputType))];
  const native = knownNativeModelOutputTypes(model);
  const types = declared ?? native ?? (boundTypes.length ? boundTypes : [knownModelOutputType(model) ?? 'text']);
  return { type: types[0], types, ambiguous: !declared && !native && types.length > 1,
    label: types.map(type => MODEL_OUTPUT_LABELS[type]).join(' / '),
    source: declared ? 'declared' : native ? 'known' : boundTypes.length ? 'endpoint' : knownModelOutputType(model) ? 'known' : 'default' };
}

export function generationOnlyModelNotice(providerId: string, model: string): string | undefined {
  const profile = modelOutputProfile(providerId, model);
  if (profile.type === 'text') { return undefined; }
  return imageOnlyModelNotice(model) || `${model} 已配置为${profile.label}生成模型，不能作为 Agent 工具编排模型。请在对话中选择该模型直接生成；如未配置，请在设置 → 模型核对生成协议与费用。未发送聊天请求。`;
}
