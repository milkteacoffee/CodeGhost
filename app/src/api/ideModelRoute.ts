import { persistentStorage } from './persistentKv';
import { providerById, PROVIDERS } from '../data/providers';
import { getConfiguredModels, getEffectiveBaseUrl, getEffectiveProtocol, listCustomRelayIds } from './providerConfig';
import { getProviderOverride } from './providerConfigStore';
import { modelCapabilityPresentation } from './modelCapabilityPresentation';

/** 配置损坏时停止读取，不能把解析失败当成空配置并回退到其他模型。 */
export function assertIdeConfigurationReadable() {
  const raw = persistentStorage.getItem('codeghost.provider-config.v1');
  if (raw === null) return;
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('模型配置无法读取，原配置已保留，请检查后重试'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !value.providers
    || typeof value.providers !== 'object' || Array.isArray(value.providers)) throw new Error('模型配置格式无效，原配置已保留');
}

// 只用于公开配置的变更检测，不作为权限或安全散列；凭据和请求头不参与投影。
export function idePublicRevision(value: unknown): string {
  const raw = JSON.stringify(value);
  let hash = 2166136261;
  for (let index = 0; index < raw.length; index++) hash = Math.imul(hash ^ raw.charCodeAt(index), 16777619);
  return `${raw.length}-${(hash >>> 0).toString(16)}`;
}

/** 每条任务固定供应商与模型身份，配置改变时显式失败，不能悄悄接到同名模型。 */
export function inspectIdeModelRoute(providerId: string, model: string, expected?: string) {
  assertIdeConfigurationReadable();
  if (![...PROVIDERS.map(provider => provider.id), ...listCustomRelayIds()].includes(providerId)
    || getProviderOverride(providerId).enabled === false
    || !getConfiguredModels(providerById(providerId)).includes(model)) throw new Error('所选供应商或模型已不可用，请重新选择模型');
  const revision = ideModelRouteRevision(providerId, model);
  if (expected && revision !== expected) throw new Error('这个模型的配置已变化，任务未发送，请重新选择模型后继续');
  return { revision, providerId, model };
}

export function ideModelRouteRevision(providerId: string, model: string): string {
  return idePublicRevision({ providerId, model, protocol: getEffectiveProtocol(providerId), baseUrl: getEffectiveBaseUrl(providerId),
    enabled: getProviderOverride(providerId).enabled !== false, capabilities: getProviderOverride(providerId).modelCapabilities?.[model],
    localAuth: getProviderOverride(providerId).localAuth,
    nativeOutput: getProviderOverride(providerId).nativeOutput,
    catalog: getProviderOverride(providerId).catalogCapabilities?.[model] });
}

export function ideModelContextLimit(providerId: string, model: string): number | undefined {
  const override = getProviderOverride(providerId);
  const limit = modelCapabilityPresentation(model, override.modelCapabilities?.[model], override.catalogCapabilities?.[model]).contextTokens;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1000 || limit > 2_000_000)) {
    throw new Error('此模型的上下文窗口无效，请在模型设置修正');
  }
  return limit;
}
