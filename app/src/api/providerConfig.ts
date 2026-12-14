import { approvedHttpModelUrl } from './modelTransport';
import { OLLAMA_PROVIDER } from './ollamaEndpoint';
import { isLocalModelProvider, isLocalServiceModel, localModelBaseUrl } from './localModelServices';
import { persistentStorage } from './persistentKv';
import { clearEndpointHealth, endpointKey, failEndpoint, getEndpointHealth, initializeEndpointHealth, succeedEndpoint, type ProviderFailure } from './providerHealth';
import { recordEndpointStat, type EndpointObservation } from './providerStats';
import { expandFailoverQueue } from './providerFailover';
import type { Provider } from '../data/types';
import { PROVIDERS, providerById } from '../data/providers';
import { getBailianPlanBaseUrl } from './keyring';
import type { FailoverTuning } from './failoverTuning';
import { priceTokenUsage } from './modelPricing';
import type { TokenUsage } from './tokenUsage';
import { modelOutputProfile, readModelGenerationEndpoints } from './modelOutput';

import { getProviderOverride, saveProviderOverride, readProviderStore as readStore, removeProviderOverride, uniqueModels } from './providerConfigStore';
import type { ModelProtocol, ModelPricing } from './providerConfigStore';
export { getProviderOverride, saveProviderOverride } from './providerConfigStore';
export type { ModelProtocol, ModelCapabilities, ModelPricing, ProviderOverride, ProviderConfigStore } from './providerConfigStore';
export { listCustomRelayIds, createCustomRelay, listRelayGroupIds, createRelayGroup } from './providerKeyGroups';

export interface ModelRouteTarget {
  providerId: string;
  model: string;
}

export interface ModelRoutingConfig {
  advanced?: Partial<FailoverTuning>;
  /** 仅在用户明确开启后，才允许把任务发送给队列中的其他供应商。 */
  failoverEnabled: boolean;
  providerOrder: string[];
  /** 每个供应商的模型优先级；切换供应商时使用队首模型。 */
  modelOrder: Record<string, string[]>;
  strategy: 'standard' | 'architect-executor';
  architect?: ModelRouteTarget;
  executor?: ModelRouteTarget;
  cheapModel?: ModelRouteTarget;
  /** 用户明确开启后，仅明确只读工具运行可改用已配置的经济模型。 */
  readOnlyEconomyEnabled?: boolean;
  /** 默认关闭；经济模型仅在明确未输出的模型级故障时回同供应商原选模型。 */
  readOnlyEconomyUpgradeEnabled?: boolean;
  updatedAt: string;
}

const ROUTING_STORAGE_KEY = 'codeghost.model-routing.v1';

function uniqueText(values: unknown[]): string[] {
  return Array.from(new Set(values
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean)));
}

export function getModelRoutingConfig(): ModelRoutingConfig {
  const fallback: ModelRoutingConfig = {
    failoverEnabled: false,
    providerOrder: [],
    modelOrder: {},
    strategy: 'standard',
    readOnlyEconomyEnabled: false,
    readOnlyEconomyUpgradeEnabled: false,
    updatedAt: new Date().toISOString(),
  };
  try {
    const parsed = JSON.parse(persistentStorage.getItem(ROUTING_STORAGE_KEY) || 'null') as Partial<ModelRoutingConfig> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;
    const modelOrder = Object.fromEntries(Object.entries(parsed.modelOrder ?? {}).map(([providerId, models]) => [
      providerId,
      uniqueModels(Array.isArray(models) ? models : []),
    ]));
    const target = (value: unknown): ModelRouteTarget | undefined => {
      if (!value || typeof value !== 'object') return undefined;
      const record = value as Record<string, unknown>;
      const providerId = typeof record.providerId === 'string' ? record.providerId.trim() : '';
      const model = typeof record.model === 'string' ? record.model.trim() : '';
      return providerId && model ? { providerId, model } : undefined;
    };
    return {
      failoverEnabled: parsed.failoverEnabled === true,
      providerOrder: uniqueText(Array.isArray(parsed.providerOrder) ? parsed.providerOrder : []),
      modelOrder,
      strategy: parsed.strategy === 'architect-executor' ? 'architect-executor' : 'standard',
      architect: target(parsed.architect),
      executor: target(parsed.executor),
      cheapModel: target(parsed.cheapModel),
      readOnlyEconomyEnabled: parsed.readOnlyEconomyEnabled === true,
      readOnlyEconomyUpgradeEnabled: parsed.readOnlyEconomyUpgradeEnabled === true,
      advanced: parsed.advanced && typeof parsed.advanced === 'object' && !Array.isArray(parsed.advanced) ? parsed.advanced : undefined,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : fallback.updatedAt,
    };
  } catch {
    return fallback;
  }
}

export function saveModelRoutingConfig(config: Omit<ModelRoutingConfig, 'updatedAt'>): ModelRoutingConfig {
  const normalized: ModelRoutingConfig = {
    ...config,
    readOnlyEconomyEnabled: config.readOnlyEconomyEnabled === true,
    readOnlyEconomyUpgradeEnabled: config.readOnlyEconomyUpgradeEnabled === true,
    providerOrder: uniqueText(config.providerOrder),
    modelOrder: Object.fromEntries(Object.entries(config.modelOrder).map(([providerId, models]) => [providerId, uniqueModels(models)])),
    updatedAt: new Date().toISOString(),
  };
  persistentStorage.setItem(ROUTING_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

export function getProviderModelQueue(providerId: string, config = getModelRoutingConfig()): string[] {
  const available = getConfiguredModels(providerById(providerId));
  const ordered = uniqueModels(config.modelOrder[providerId] ?? []).filter(model => available.includes(model));
  return [...ordered, ...available.filter(model => !ordered.includes(model))];
}

/** 主选供应商保持用户当前模型；随后按模型优先级在同站内降级，最后才轮到队列中的其它供应商。 */
export function buildFailoverCandidates(providerId: string, model: string, config = getModelRoutingConfig()): ModelRouteTarget[] {
  if (isLocalModelProvider(providerId)) return [{ providerId, model }];
  return expandFailoverQueue(providerId, model, config, { modelQueue: id => getProviderModelQueue(id, config) })
    .filter(target => !isLocalModelProvider(target.providerId));
}

export function isProviderRouteUnavailable(providerId: string): 'balance' | 'failures' | null {
  const health = getProviderHealth(providerId);
  if (health.status === 'open') return health.lastError?.kind === 'quota' ? 'balance' : 'failures';
  return null;
}

/**
 * 模型级健康只影响排序与展示，不参与「供应商是否可用」的判断。
 * `half-open` 在这里算可用：冷却已经到期，必须真发一次请求才知道恢复没有。
 */
export function getModelHealth(providerId: string, model: string) {
  return getEndpointHealth(endpointKey(providerId, model));
}

export function isModelRouteUnavailable(providerId: string, model: string): boolean {
  return getModelHealth(providerId, model).status === 'open';
}

export function recordModelFailure(providerId: string, model: string, failure: ProviderFailure): number {
  return failEndpoint(endpointKey(providerId, model), failure).consecutiveFailures;
}

export function recordModelSuccess(providerId: string, model: string, durationMs?: number) {
  succeedEndpoint(endpointKey(providerId, model), durationMs);
}

export function resetModelFailure(providerId: string, model: string) {
  succeedEndpoint(endpointKey(providerId, model));
}

export function getProviderHealth(providerId: string) {
  const override = getProviderOverride(providerId);
  const exhausted = override.balance !== undefined && override.balance <= 0;
  const health = initializeEndpointHealth(providerId, override.failureCount || 0, exhausted);
  return exhausted && health.status === 'closed' ? failEndpoint(providerId, { kind: 'quota', code: 402 }) : health;
}

export function markProviderBalanceExhausted(providerId: string): void {
  saveProviderOverride(providerId, { balance: 0 });
}

export function getEffectiveBaseUrl(providerId: string): string {
  const override = getProviderOverride(providerId);
  if (isLocalModelProvider(providerId)) return override.enabled === true ? localModelBaseUrl(providerId, override.baseUrl ?? '') : '';
  const provider = providerById(providerId);
  const baseUrl = (override.baseUrl || provider.base || '').replace(/\/$/, '');
  return isSafeModelBaseUrl(baseUrl, override.insecureHttpOrigin) ? baseUrl : '';
}

export function removeCustomRelay(providerId: string): void {
  if (!providerId.startsWith('oneapi-')) return;
  const store = readStore();
  if (Object.values(store.providers).some(item => item.parentProviderId === providerId)) throw new Error('请先删除中转站内的其它密钥分组');
  const routing = getModelRoutingConfig();
  const affected = routing.providerOrder.includes(providerId) || providerId in routing.modelOrder
    || [routing.architect, routing.executor, routing.cheapModel].some(target => target?.providerId === providerId);
  if (affected) {
    const providerOrder = routing.providerOrder.filter(id => id !== providerId);
    const modelOrder = { ...routing.modelOrder };
    delete modelOrder[providerId];
    const architect = routing.architect?.providerId === providerId ? undefined : routing.architect;
    const executor = routing.executor?.providerId === providerId ? undefined : routing.executor;
    const cheapModel = routing.cheapModel?.providerId === providerId ? undefined : routing.cheapModel;
    saveModelRoutingConfig({ ...routing, providerOrder, modelOrder, architect, executor, cheapModel,
      failoverEnabled: routing.failoverEnabled && providerOrder.length >= 2,
      strategy: architect && executor ? routing.strategy : 'standard',
      readOnlyEconomyEnabled: routing.readOnlyEconomyEnabled && Boolean(cheapModel),
      readOnlyEconomyUpgradeEnabled: routing.readOnlyEconomyUpgradeEnabled && Boolean(cheapModel) });
  }
  removeProviderOverride(providerId);
}

export function getEffectiveProtocol(providerId: string): ModelProtocol {
  if (isLocalModelProvider(providerId)) return 'openai';
  return getProviderOverride(providerId).protocol || (providerById(providerId).protocol === 'anthropic' ? 'anthropic' : 'openai');
}

export function normalizeModelBaseUrl(value: string, protocol: ModelProtocol): string {
  const base = value.trim().replace(/\/+$/, '');
  if (protocol === 'anthropic') return base.replace(/\/v1\/(?:messages|models)$/, '').replace(/\/(?:messages|models)$/, '');
  if (protocol === 'responses') return base.replace(/\/(?:responses|models)$/, '');
  if (protocol === 'gemini') return base.replace(/\/models$/, '');
  return base.replace(/\/chat\/completions$/, '').replace(/\/models$/, '');
}

/** 显示与发送共用同一地址构造，禁止跨协议互相顶替。 */
export function buildModelEndpoint(value: string, protocol: ModelProtocol, insecureHttpOrigin = ''): string {
  const base = normalizeModelBaseUrl(value, protocol);
  if (!isSafeModelBaseUrl(base, insecureHttpOrigin)) return '';
  const path = new URL(base).pathname;
  if (protocol === 'gemini') {
    if (!/\/v1(?:beta|alpha)?$/.test(path)) return '';
    return `${base}/models`;
  }
  if (protocol === 'responses') {
    // Responses 与 Chat Completions 是两个接口：把 /chat/completions 当 Responses 发
    // 会直接被服务端拒绝，反之亦然。这里只接受真正指向 Responses 的地址形态。
    if (/\/(?:chat\/completions|messages|completions)$/.test(path)) return '';
    return `${base}/responses`;
  }
  if (/\/(?:responses?|models)(?:\/|$)/.test(path)) return '';
  if (protocol === 'anthropic') {
    if (/\/(?:chat\/completions|compatible-mode\/v1)$/.test(base)) return '';
    return `${base}${/\/v1$/.test(base) ? '/messages' : '/v1/messages'}`;
  }
  if (/\/(?:apps\/anthropic(?:\/v1)?|messages)$/.test(base)) return '';
  return `${base}/chat/completions`;
}

export function getEffectiveEndpoint(providerId: string, apiKey = ''): string {
  if (isLocalModelProvider(providerId)) {
    const base = getEffectiveBaseUrl(providerId);
    return base ? base + '/chat/completions' : '';
  }
  const override = getProviderOverride(providerId);
  const provider = providerById(providerId);
  const protocol = getEffectiveProtocol(providerId);
  const planBaseUrl = providerId === 'qwen' ? getBailianPlanBaseUrl(apiKey) : '';
  // 旧版本可能把 Coding Plan 密钥保存成通用按量地址。该地址与 sk-ws-/sk-sp- 不匹配，
  // 不能继续沿用；仅自动修正官方通用默认值，用户显式填写的工作空间域名仍由其配置负责。
  const genericBailianBase = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  const overrideBase = override.baseUrl?.trim().replace(/\/+$/, '');
  const workspaceKey = providerId === 'qwen' && apiKey.trim().toLowerCase().startsWith('sk-ws-');
  const shouldReplaceGenericPlanBase = providerId === 'qwen' && planBaseUrl && overrideBase === genericBailianBase;
  const shouldRejectGenericWorkspaceBase = workspaceKey && overrideBase === genericBailianBase;
  if (overrideBase && !shouldReplaceGenericPlanBase && !shouldRejectGenericWorkspaceBase) return buildModelEndpoint(overrideBase, protocol, override.insecureHttpOrigin);
  if (planBaseUrl) return protocol === 'openai' ? buildModelEndpoint(planBaseUrl, protocol) : '';
  if (workspaceKey) return '';
  if (override.protocol && override.protocol !== provider.protocol) return buildModelEndpoint(provider.base || '', protocol);
  return isSafeModelBaseUrl(provider.endpoint || '') ? provider.endpoint || '' : '';
}

/** HTTPS 默认允许；远程 HTTP 必须得到对当前来源的明确授权。 */
export function isSafeModelBaseUrl(value: string, insecureHttpOrigin = ''): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === 'https:') return true;
    return approvedHttpModelUrl(url, insecureHttpOrigin);
  } catch {
    return false;
  }
}

export function getConfiguredProviderIds(): string[] {
  const store = readStore();
  const enabled = PROVIDERS.filter((provider) => store.providers[provider.id]?.enabled === true);
  const rest = PROVIDERS.filter((provider) => !isLocalModelProvider(provider.id) && store.providers[provider.id]?.enabled !== true && store.providers[provider.id]?.enabled !== false);
  const custom = Object.keys(store.providers).filter(id => id.startsWith('oneapi-'));
  return [...enabled, ...rest].map((provider) => provider.id).concat(custom);
}

export function getFailureCount(providerId: string): number {
  const health = getEndpointHealth(providerId);
  return health.rev > 0 ? health.consecutiveFailures : getProviderOverride(providerId).failureCount ?? 0;
}

export function recordProviderSuccess(providerId: string, durationMs?: number, observation?: EndpointObservation) {
  const previous = getProviderHealth(providerId);
  saveProviderOverride(providerId, { failureCount: 0, ...(previous.lastError?.kind === 'quota' ? { balance: undefined } : {}) });
  succeedEndpoint(providerId, durationMs);
  recordEndpointStat(providerId, observation?.model ?? '', { ok: true, durationMs, previous: observation?.previous });
}

export function recordProviderFailure(providerId: string, failure: ProviderFailure = { kind: 'network', code: 0 },
  observation?: EndpointObservation & { durationMs: number; healthScope: 'provider' | 'model' | 'none' }): number {
  recordEndpointStat(providerId, observation?.model ?? '', { ok: false, durationMs: observation?.durationMs, previous: observation?.previous });
  if (observation?.healthScope === 'none') return getFailureCount(providerId);
  if (observation?.healthScope === 'model') return recordModelFailure(providerId, observation.model, failure);
  getProviderHealth(providerId);
  const resetAt = Date.parse(getProviderOverride(providerId).quotaResetAt || '');
  return failEndpoint(providerId, failure, Number.isFinite(resetAt) ? resetAt : undefined).consecutiveFailures;
}

/** 重置该供应商的健康状态，连同它下面每个模型的冷却记录一起清掉。 */
export function resetProviderFailure(providerId: string) {
  saveProviderOverride(providerId, { failureCount: 0 });
  clearEndpointHealth(providerId);
  succeedEndpoint(providerId);
}

export function getConfiguredHeaders(providerId: string): Record<string, string> {
  if (providerId === OLLAMA_PROVIDER) return {};
  const headers = getProviderOverride(providerId).headers ?? {};
  return Object.fromEntries(Object.entries(headers).filter(([key, value]) => key.trim() && value.trim()));
}

export function getPricing(providerId: string, model: string): ModelPricing | null {
  if (providerId === OLLAMA_PROVIDER) return { currency: 'CNY', inputPerMillion: 0, outputPerMillion: 0 };
  return getProviderOverride(providerId).pricing?.[model] ?? null;
}

export function calculateCost(providerId: string, model: string, inputTokens: number, outputTokens: number, cache: Pick<TokenUsage, 'cacheReadTokens' | 'cacheWriteTokens'> = {}): number {
  const pricing = getPricing(providerId, model);
  return priceTokenUsage({ inputTokens, outputTokens, ...cache }, pricing).cost ?? 0;
}

export function applyUsageCost(providerId: string, model: string, inputTokens: number, outputTokens: number, cache: Pick<TokenUsage, 'cacheReadTokens' | 'cacheWriteTokens'> = {}): { cost: number; balance?: number; lowBalance: boolean } {
  const cost = calculateCost(providerId, model, inputTokens, outputTokens, cache);
  const override = getProviderOverride(providerId);
  if (override.balance === undefined) return { cost, lowBalance: false };
  const balance = Math.max(0, override.balance - cost);
  saveProviderOverride(providerId, { balance });
  const budget = override.budget ?? 0;
  return { cost, balance, lowBalance: budget > 0 && balance <= budget };
}

export function getFlagshipModel(provider: Provider): string {
  const override = getProviderOverride(provider.id);
  const endpoints = readModelGenerationEndpoints();
  const models = getConfiguredModels(provider).filter(model => modelOutputProfile(provider.id, model, {
    endpoints, capabilities: override.modelCapabilities ?? {}, catalog: override.catalogCapabilities ?? {},
  }).type === 'text');
  return models.includes(override.flagshipModel?.trim() ?? '')
    ? override.flagshipModel!.trim()
    : models[0] || '';
}

export function getConfiguredModels(provider: Provider): string[] {
  const override = getProviderOverride(provider.id);
  if (isLocalModelProvider(provider.id)) return getEffectiveBaseUrl(provider.id)
    ? uniqueModels(override.models ?? []).filter(model => isLocalServiceModel(provider.id, model)) : [];
  const selected = uniqueModels(override.models ?? []).filter(model => model !== '自定义模型名称');
  if (override.models !== undefined || override.parentProviderId) return selected;
  return uniqueModels([override.flagshipModel ?? '']).filter(model => model !== '自定义模型名称');
}

/** 与实际发送共用端点解析；密钥只在当前调用内使用，不存储或返回。 */
export function isProviderConnectionComplete(providerId: string, hasApiKey: boolean, apiKey = ''): boolean {
  if (!hasApiKey && (!isLocalModelProvider(providerId) || getProviderOverride(providerId).localAuth)) return false;
  const provider = providerById(providerId);
  const override = getProviderOverride(providerId);
  if (provider.type === 'relay' && !override.baseUrl?.trim()) return false;
  return Boolean(getConfiguredModels(provider).length && getEffectiveEndpoint(providerId, apiKey));
}

export function hasModelAccess(providerId: string, apiKey: string): boolean {
  return isLocalModelProvider(providerId) ? isProviderConnectionComplete(providerId, Boolean(apiKey?.trim()), apiKey) : Boolean(apiKey?.trim());
}

export function isTextOnlyLocalModel(providerId: string, model: string): boolean {
  const override = getProviderOverride(providerId);
  return isLocalModelProvider(providerId) && (override.modelCapabilities?.[model]?.tools
    ?? override.catalogCapabilities?.[model]?.tools) !== true;
}

/** 固定错误码，不包含地址或凭据；不猜测业务空间密钥的专属域名。 */
export function endpointConfigurationError(providerId: string, apiKey: string): string {
  return providerId === 'qwen' && apiKey.trim().toLowerCase().startsWith('sk-ws-')
    ? 'BAILIAN_WORKSPACE_ENDPOINT_REQUIRED'
    : 'ENDPOINT_NOT_FOUND';
}

export function parseHeadersInput(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (key && value) headers[key] = value;
  }
  return headers;
}

export function stringifyHeaders(headers: Record<string, string> = {}): string {
  return Object.entries(headers).map(([key, value]) => `${key}: ${value}`).join('\n');
}
