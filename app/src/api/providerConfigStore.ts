import { persistentStorage, updatePersistentItem } from './persistentKv';
import { providerById } from '../data/providers';
import type { ModelPrice } from './modelPricing';
import { configuredModelOutputType, type ModelOutputType } from './modelOutputTypes';

export type ModelPricing = ModelPrice;

/**
 * 模型接口协议。
 *
 * - `openai`：`/chat/completions`，兼容面最广，绝大多数国内外供应商都支持。
 * - `anthropic`：`/v1/messages`，Claude 系列原生协议。
 * - `responses`：`/v1/responses`，OpenAI 新一代接口。与 Chat Completions 不是
 *   「同一接口的别名」：请求体用 `input` 而非 `messages`，工具与输出的字段名也不同，
 *   所以必须是独立协议，不能互相顶替。
 * - `gemini`：Google原生`streamGenerateContent`，使用contents、专用认证和part签名。
 */
export type ModelProtocol = 'openai' | 'anthropic' | 'responses' | 'gemini';

export interface ModelCapabilities {
  cachePolicy?: import('./modelCachePolicy').ModelCachePolicy;
  outputType?: ModelOutputType;
  outputTypes?: ModelOutputType[];
  reasoning?: import('./modelReasoning').ReasoningProfile;
  reasoningLevel?: import('../data/types').PowerLevel;
  flash?: boolean;
  vision?: boolean;
  audioInput?: boolean;
  tools?: boolean;
  contextTokens?: number;
  maxOutputTokens?: number;
  thinkingBudgetTokens?: number;
}

export interface ProviderOverride {
  /** 本机兼容服务可选鉴权；密钥仅保存在系统凭据库。 */
  localAuth?: boolean;
  subscriptionGateway?: import('./subscriptionGateways').SubscriptionGateway;
  nativeOutput?: boolean;
  displayName?: string;
  protocol?: ModelProtocol;
  protocolBaseUrls?: Partial<Record<ModelProtocol, string>>;
  parentProviderId?: string;
  groupName?: string;
  baseUrl?: string;
  insecureHttpOrigin?: string;
  headers?: Record<string, string>;
  flagshipModel?: string;
  models?: string[];
  modelCapabilities?: Record<string, ModelCapabilities>;
  catalogCapabilities?: Record<string, ModelCapabilities>;
  pricing?: Record<string, ModelPricing>;
  budget?: number;
  balance?: number;
  balanceCurrency?: string;
  quotaResetAt?: string;
  failureCount?: number;
  enabled?: boolean;
}

export interface ProviderConfigStore {
  providers: Record<string, ProviderOverride>;
  updatedAt: string;
}

const STORAGE_KEY = 'codeghost.provider-config.v1';

export function readProviderStore(raw = persistentStorage.getItem(STORAGE_KEY)): ProviderConfigStore {
  try {
    const parsed = JSON.parse(raw || 'null') as ProviderConfigStore | null;
    if (parsed?.providers && typeof parsed.providers === 'object') return parsed;
  } catch { /* ignore malformed local config */ }
  return { providers: {}, updatedAt: new Date().toISOString() };
}



export function getProviderOverride(providerId: string): ProviderOverride {
  const providers = readProviderStore().providers;
  const own = providers[providerId] ?? {};
  const parent = own.parentProviderId && own.parentProviderId !== providerId ? providers[own.parentProviderId] : undefined;
  // 分组只共享网关地址，模型、凭据、计价与故障计数仍各自独立。
  if (!parent) return own;
  const displayName = providerById(own.parentProviderId!).type === 'relay'
    ? `${parent.displayName || providerById(own.parentProviderId!).name} · ${own.groupName || '默认分组'}`
    : own.displayName;
  return { ...own, displayName, baseUrl: parent.baseUrl, insecureHttpOrigin: parent.insecureHttpOrigin,
    subscriptionGateway: parent.subscriptionGateway, localAuth: parent.localAuth, protocol: parent.protocol, protocolBaseUrls: parent.protocolBaseUrls };
}

export function saveProviderOverride(providerId: string, patch: ProviderOverride) {
  const updatedAt = new Date().toISOString();
  updatePersistentItem(STORAGE_KEY, raw => serializeProviderOverride(raw,providerId,patch,updatedAt));
}

/** 保留同一供应商合并规则，供严格前像CAS操作生成候选，不执行保存。 */
export function serializeProviderOverride(raw:string|null,providerId:string,patch:ProviderOverride,updatedAt=new Date().toISOString()):string{
    const store = readProviderStore(raw);
    const merged = {
      ...store.providers[providerId],
      ...patch,
    };
    const models = uniqueModels(merged.models ?? [merged.flagshipModel ?? '']);
    const chatModels = models.filter(model => configuredModelOutputType(model, merged.modelCapabilities?.[model], merged.catalogCapabilities?.[model]) === 'text');
    store.providers[providerId] = {
      ...merged,
      ...(models.length ? {
        models,
        flagshipModel: merged.flagshipModel?.trim() === '' ? '' : chatModels.includes(merged.flagshipModel?.trim() ?? '')
          ? merged.flagshipModel?.trim()
          : chatModels[0] || '',
      } : {}),
    };
    return JSON.stringify({ ...store, updatedAt });
}

export function removeProviderOverride(providerId: string): void {
  updatePersistentItem(STORAGE_KEY, raw => {
    const store = readProviderStore(raw);
    if (Object.values(store.providers).some(item => item.parentProviderId === providerId)) {
      throw new Error('请先删除中转站内的其它密钥分组');
    }
    delete store.providers[providerId];
    return JSON.stringify({ ...store, updatedAt: new Date().toISOString() });
  });
}

export function uniqueModels(models: unknown[]): string[] {
  return Array.from(new Set(models
    .filter((model): model is string => typeof model === 'string')
    .map((model) => model.trim())
    .filter(Boolean)));
}
