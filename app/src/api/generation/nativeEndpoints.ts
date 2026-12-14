import { providerById } from '../../data/providers';
import { getProviderOverride, readProviderStore, type ModelProtocol } from '../providerConfigStore';
import { declaredModelOutputTypes, knownNativeModelOutputTypes } from '../modelOutputTypes';
import { normalizeGenerationBaseUrl } from './protocols';
import type { GenerationEndpoint, GenerationShape } from './types';

function nativeIdentity(providerId: string, model: string, kind: string): string {
  let checksum = 14695981039346656037n;
  for (const byte of new TextEncoder().encode(JSON.stringify([providerId, model, kind]))) {
    checksum = BigInt.asUintN(64, (checksum ^ BigInt(byte)) * 1099511628211n);
  }
  return 'native-' + checksum.toString(16).padStart(16, '0');
}

export function nativeModelGenerationShape(baseUrl: string, protocol: ModelProtocol, kind: string): GenerationShape | undefined {
  const host = new URL(baseUrl).hostname;
  if (host === 'generativelanguage.googleapis.com' && kind === 'image') return 'gemini-content-image';
  if (kind === 'image' && protocol === 'responses') return 'openai-responses-image';
  if (protocol === 'openai') {
    if (kind === 'image') return 'openai-chat-image';
    if (kind === 'audio-speech') return 'openai-chat-audio';
  }
  return undefined;
}

export function withNativeModelEndpoints(saved: GenerationEndpoint[]): GenerationEndpoint[] {
  const result = saved.filter(endpoint => !endpoint.managedByModel);
  const identities = new Set(result.map(endpoint => endpoint.id));
  for (const providerId of Object.keys(readProviderStore().providers)) {
    const provider = getProviderOverride(providerId);
    if (provider.enabled !== true) continue;
    const definition = providerById(providerId);
    const protocol = provider.protocol ?? (definition.protocol === 'anthropic' ? 'anthropic' : 'openai');
    const baseUrl = provider.protocolBaseUrls?.[protocol] || provider.baseUrl || definition.base || '';
    for (const model of provider.models ?? []) {
      const types = declaredModelOutputTypes(model, provider.modelCapabilities?.[model], provider.catalogCapabilities?.[model])
        ?? knownNativeModelOutputTypes(model);
      if (!types || types.length < 2) continue;
      for (const kind of types) {
        if (kind === 'text' || result.some(endpoint => endpoint.providerId === providerId && endpoint.models.includes(model)
          && (endpoint.kind === kind || (kind === 'image' && endpoint.kind === 'image-edit')))) continue;
        let shape: GenerationShape | undefined;
        let normalized: string;
        try {
          shape = nativeModelGenerationShape(baseUrl, protocol, kind);
          if (!shape) continue;
          normalized = normalizeGenerationBaseUrl(shape === 'gemini-content-image' ? baseUrl.replace(/\/openai\/?$/, '') : baseUrl, shape, true, provider.insecureHttpOrigin);
        } catch { continue; }
        const id = nativeIdentity(providerId, model, kind);
        if (identities.has(id)) throw new Error('模型生成路由身份冲突，未自动选择端点');
        identities.add(id);
        result.push({ id, providerId, managedByModel: true, kind, shape, baseUrl: normalized,
          insecureHttpOrigin: provider.insecureHttpOrigin,
          label: model.slice(0, 100), models: [model], enabled: true, verified: false });
        if (result.length > 32) throw new Error('生成端点最多32个，请减少已选择的生成模型或兼容端点');
      }
    }
  }
  return result;
}
