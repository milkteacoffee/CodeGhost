import { readProviderStore, getProviderOverride } from '../providerConfigStore';
import { getEffectiveBaseUrl } from '../providerConfig';
import { getProviderConnectionName } from '../providerKeyGroups';
import { GENERATION_PRESETS, publicGenerationUrl } from './registry';
import type { GenerationEndpoint, GenerationShape } from './types';
import { imageOnlyModelNotice } from './protocols';
import type { StudioKind } from './studioDefaults';

export interface ProviderImageTarget { providerId: string; model?: string; configure?: boolean }
export interface ProviderGenerationTarget extends ProviderImageTarget { kind?: StudioKind }

export function providerGenerationTarget(detail: unknown): ProviderGenerationTarget | undefined {
  const target = providerImageTarget(detail);
  if (!target) { return undefined; }
  const kind = (detail as Record<string, unknown>).kind;
  if (kind !== undefined && !['image', 'video', 'audio-speech', 'audio-sfx'].includes(kind as string)) { return undefined; }
  return { ...target, ...(kind ? { kind: kind as StudioKind } : {}) };
}

export function generationEndpointsForTarget(endpoints: GenerationEndpoint[], target: ProviderGenerationTarget) {
  const kind = target.kind || 'image';
  return endpoints.filter(endpoint => (endpoint.kind === kind || (kind === 'image' && endpoint.kind === 'image-edit'))
    && endpoint.providerId === target.providerId && (!target.model || endpoint.models.includes(target.model)));
}

export function providerGenerationDraft(target: ProviderGenerationTarget, endpoints: GenerationEndpoint[]): GenerationEndpoint {
  const matches = generationEndpointsForTarget(endpoints, target);
  if (matches.length === 1) { return structuredClone(matches[0]); }
  const kind = target.kind || 'image';
  const preset = GENERATION_PRESETS.find(endpoint => endpoint.kind === kind && target.model && endpoint.models.includes(target.model));
  const shape = preset?.shape || (kind === 'image' ? 'openai-images' : 'custom');
  const baseUrl = getEffectiveBaseUrl(target.providerId);
  let generationBaseUrl = baseUrl;
  try { generationBaseUrl = generationConnectionUrl(baseUrl, shape, getProviderOverride(target.providerId).insecureHttpOrigin); } catch { generationBaseUrl = baseUrl; }
  return { id: kind + '-' + crypto.randomUUID(), label: getProviderConnectionName(target.providerId) + ' · ' + kind,
    kind, shape, baseUrl: generationBaseUrl, insecureHttpOrigin: getProviderOverride(target.providerId).insecureHttpOrigin, models: target.model ? [target.model] : [],
    limits: preset?.limits ? structuredClone(preset.limits) : undefined, downloadHosts: preset?.downloadHosts?.slice(),
    enabled: false, verified: false };
}

export function providerImageTarget(detail: unknown): ProviderImageTarget | undefined {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) { return undefined; }
  const record = detail as Record<string, unknown>;
  if (typeof record.providerId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(record.providerId)) {
    return undefined;
  }
  return { providerId: record.providerId, model: typeof record.model === 'string' ? record.model.slice(0, 160) : undefined,
    configure: record.configure === true };
}

export function imageEndpointForTarget(endpoints: GenerationEndpoint[], target: ProviderImageTarget) {
  return endpoints.find(endpoint => ['image', 'image-edit'].includes(endpoint.kind)
    && endpoint.providerId === target.providerId && (!target.model || endpoint.models.includes(target.model)));
}

export function providerImageDraft(target: ProviderImageTarget, endpoints: GenerationEndpoint[]): GenerationEndpoint {
  const existing = imageEndpointForTarget(endpoints, target);
  if (existing) { return structuredClone(existing); }
  return { id: 'image-' + crypto.randomUUID(), label: getProviderConnectionName(target.providerId) + ' · 图片',
    kind: 'image', shape: 'openai-images', baseUrl: getEffectiveBaseUrl(target.providerId), insecureHttpOrigin: getProviderOverride(target.providerId).insecureHttpOrigin,
    models: target.model && imageOnlyModelNotice(target.model) ? [target.model] : [], enabled: false, verified: false };
}

export function generationConnections() {
  return Object.keys(readProviderStore().providers).map(providerId => ({
    providerId, label: getProviderConnectionName(providerId), baseUrl: getEffectiveBaseUrl(providerId),
    insecureHttpOrigin: getProviderOverride(providerId).insecureHttpOrigin,
  })).filter(connection => Boolean(connection.baseUrl));
}

export function generationConnectionUrl(baseUrl: string, shape: GenerationShape, insecureHttpOrigin = ''): string {
  const url = new URL(publicGenerationUrl(baseUrl, insecureHttpOrigin));
  if (['gemini-image', 'gemini-content-image'].includes(shape) && url.hostname === 'generativelanguage.googleapis.com') {
    url.pathname = url.pathname.replace(/\/openai$/, '');
  }
  if (shape.startsWith('qwen-') && /^dashscope(?:-intl|-us)?\.aliyuncs\.com$/.test(url.hostname)) {
    url.pathname = url.pathname.replace(/\/compatible-mode\/v1$/, '');
  }
  return publicGenerationUrl(url.href, insecureHttpOrigin);
}
