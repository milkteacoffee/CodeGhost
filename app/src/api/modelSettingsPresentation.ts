import type { ProviderOverride } from './providerConfigStore';
import type { GenerationEndpoint } from './generation/types';

/** 完整连接 ID 是唯一身份；同品牌的独立密钥分组仍分别保留。 */
export function uniqueModelProviders<T extends { id: string }>(items: readonly T[]): T[] {
  return items.filter((item, index) => item.id && items.findIndex(candidate => candidate.id === item.id) === index);
}

export function savedSettingsModels(config: ProviderOverride): string[] {
  const models = config.models ?? (config.enabled && config.flagshipModel ? [config.flagshipModel] : []);
  return [...new Set(models.map(model => model.trim()).filter(Boolean))];
}

export function connectionGenerationEndpoints(endpoints: GenerationEndpoint[], providerId: string,
  models: string[], usedIds: ReadonlySet<string>): GenerationEndpoint[] {
  return endpoints.filter(endpoint => endpoint.providerId === providerId
    && (endpoint.models.some(model => models.includes(model)) || usedIds.has(endpoint.id)));
}
