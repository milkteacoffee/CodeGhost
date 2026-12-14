import { invoke } from '@tauri-apps/api/core';
import { testUnsavedDevelopmentCapability } from '../developmentProbe';
import { buildModelEndpoint, type ModelCapabilities } from '../providerConfig';
import { abortable } from '../requestDeadline';
import type { ChatUsage } from '../chat';
import type { ResolvedConfig } from './resolve';
import { ConfigTestFailure, configTestFailure } from '../configFailurePresentation';
import { PROVIDERS } from '../../data/providers';
import { getModelPreferenceRules, preferredModelIds } from './modelPreferences';

export interface VerifiedPasteConfig {
  providerId: string;
  baseUrl: string;
  providerName: string;
  codingModel: string;
  economyModel?: string;
  models: string[];
  usage: ChatUsage;
  message: string;
  untestedCandidates: number;
}
type Catalog = Array<{ id: string; capabilities: ModelCapabilities }>;
interface Proof { config: ResolvedConfig; catalog: Catalog; result: VerifiedPasteConfig }
// A result is usable only in this process; copied/serialized/edited results cannot authorize saving.
const proofs = new WeakMap<VerifiedPasteConfig, Proof>();
const modelChoices = new WeakMap<PasteModelChoiceRequired, { config: ResolvedConfig; catalog: Catalog; models: string[]; tested: Set<string> }>();

export class PasteModelChoiceRequired extends Error {
  readonly models: readonly string[];
  constructor(models: readonly string[]) {
    super('已读取模型列表，请选择一个模型再测试。');
    this.name = 'PasteModelChoiceRequired';
    this.models = Object.freeze([...models]);
  }
}

function createVerifiedConfig(config: ResolvedConfig, catalog: Catalog, model: string, usage: ChatUsage, untestedCandidates: number): VerifiedPasteConfig {
  const { economyPrefer } = getModelPreferenceRules(config.providerId);
  const economyModel = preferredModelIds(catalog, economyPrefer)[0];
  const result: VerifiedPasteConfig = { providerId: config.providerId, baseUrl: config.baseUrl, providerName: config.providerName,
    codingModel: model, economyModel, models: [...new Set([model, ...catalog.map(entry => entry.id)])], usage: { ...usage },
    untestedCandidates, message: '已通过原生工具参数测试；实际文件修改与命令执行仍由开发任务验证。' };
  proofs.set(result, { config: { ...config, protocolConfirmed: true }, catalog, result: structuredClone(result) });
  return result;
}

/** Catalog access alone cannot authorize saving or probing a model the user did not select. */
export async function verifyPasteModelChoice(choice: PasteModelChoiceRequired, model: string, signal?: AbortSignal): Promise<VerifiedPasteConfig> {
  signal?.throwIfAborted();
  const pending = modelChoices.get(choice);
  if (!pending || JSON.stringify(choice.models) !== JSON.stringify(pending.models) || !pending.models.includes(model)) {
    throw new ConfigTestFailure('config', '请从这次连接的模型列表中选择后再测试。');
  }
  const config = { ...pending.config, modelHint: model };
  const usage: ChatUsage = { inputTokens: 0, outputTokens: 0 };
  try {
    await testUnsavedDevelopmentCapability(config, model, signal, observed => {
      pending.tested.add(model);
      usage.inputTokens += observed.inputTokens; usage.outputTokens += observed.outputTokens;
      usage.estimated = usage.estimated || observed.estimated;
    });
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    throw configTestFailure(error, 'test', [config.apiKey]);
  }
  return createVerifiedConfig(config, pending.catalog, model, usage, pending.models.filter(id => !pending.tested.has(id)).length);
}

export function verifiedPasteProof(result: VerifiedPasteConfig): Readonly<Proof> {
  const proof = proofs.get(result);
  if (!proof || JSON.stringify(result) !== JSON.stringify(proof.result)) throw new Error('请重新测试配置后再保存。');
  return structuredClone(proof);
}

/** Choose a daily model from the proven list. No extra capability/price claim, request or save. */
export function selectPasteEconomyModel(previous: VerifiedPasteConfig, model?: string): VerifiedPasteConfig {
  const proof = verifiedPasteProof(previous);
  if (model !== undefined && !proof.result.models.includes(model)) throw new ConfigTestFailure('config', '请从这次连接的模型列表中选择。');
  if (model === previous.economyModel) return previous;
  const result: VerifiedPasteConfig = { ...proof.result, economyModel: model,
    message: model ? '已选择日常只读模型，点击“开始使用”后保存。' : '本次不设置新的日常模型，已有省钱设置保持原样。' };
  proofs.set(result, { config: proof.config, catalog: proof.catalog, result: structuredClone(result) });
  return result;
}

/** Retest one catalog model using the proven address/protocol. No fallback and no save. */
export async function verifyPasteCodingModel(previous: VerifiedPasteConfig, model: string, signal?: AbortSignal): Promise<VerifiedPasteConfig> {
  signal?.throwIfAborted();
  const proof = verifiedPasteProof(previous);
  if (!proof.result.models.includes(model)) throw new ConfigTestFailure('config', '请从这次连接的模型列表中选择。');
  if (model === previous.codingModel) return previous;
  const usage: ChatUsage = { inputTokens: 0, outputTokens: 0 };
  const config = { ...proof.config, modelHint: model };
  try {
    await testUnsavedDevelopmentCapability(config, model, signal, observed => {
      usage.inputTokens += observed.inputTokens; usage.outputTokens += observed.outputTokens;
      usage.estimated = usage.estimated || observed.estimated;
    });
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    throw configTestFailure(error, 'test', [config.apiKey]);
  }
  const result: VerifiedPasteConfig = { ...proof.result, codingModel: model, usage,
    message: '所选模型已通过编程工具测试，点击“开始使用”后保存。' };
  proofs.set(result, { config, catalog: proof.catalog, result: structuredClone(result) });
  return result;
}

/** Only the selected address is used. Catalog redirects are disabled by the native command. */
export async function verifyPasteConfig(input: ResolvedConfig, signal?: AbortSignal): Promise<VerifiedPasteConfig> {
  signal?.throwIfAborted();
  const config = { ...input };
  if (!buildModelEndpoint(config.baseUrl, config.protocol) || !config.apiKey.trim()) throw new ConfigTestFailure('config', '请先确定要连接的接口地址和密钥。');
  let catalog: Array<{ id: string; capabilities: ModelCapabilities }> = [];
  let lastFailure: ConfigTestFailure | undefined;
  const usage: ChatUsage = { inputTokens: 0, outputTokens: 0 };
  const protocols = config.protocolConfirmed ? [config.protocol] : ['openai', 'anthropic'] as const;
  for (const protocol of protocols) {
    signal?.throwIfAborted();
    const attempt = { ...config, protocol };
    if (!buildModelEndpoint(attempt.baseUrl, protocol)) continue;
    try {
      const base = attempt.baseUrl.replace(/\/+$/, '');
      catalog = await abortable(invoke<Array<{ id: string; capabilities: ModelCapabilities }>>('discover_model_catalog', {
        providerId: protocol === 'anthropic' ? 'anthropic' : attempt.providerId,
        apiKey: attempt.apiKey,
        baseUrl: protocol === 'anthropic' && !base.endsWith('/v1') ? `${base}/v1` : base,
        headers: [],
      }), signal);
      catalog = catalog.filter(entry => typeof entry.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,255}$/.test(entry.id));
    } catch (error) {
      signal?.throwIfAborted(); catalog = [];
      lastFailure = configTestFailure(error, 'catalog', [config.apiKey]);
      if (['credentials', 'quota', 'rate-limit', 'network', 'budget'].includes(lastFailure.kind)) throw lastFailure;
    }
    const { codingPrefer } = getModelPreferenceRules(attempt.providerId);
    const preferred = preferredModelIds(catalog, codingPrefer);
    const fallback = !catalog.length && !attempt.isRelay
      ? PROVIDERS.find(provider => provider.id === attempt.providerId)?.flagshipModel : undefined;
    const models = [...new Set([attempt.modelHint, ...preferred, ...catalog.filter(entry => entry.capabilities?.tools === true).map(entry => entry.id), fallback])].filter((id): id is string => Boolean(id));
    if (!models.length && catalog.length) {
      signal?.throwIfAborted();
      const choice = new PasteModelChoiceRequired([...new Set(catalog.map(entry => entry.id))]);
      modelChoices.set(choice, { config: { ...attempt, protocolConfirmed: true }, catalog: structuredClone(catalog), models: [...choice.models], tested: new Set() });
      throw choice;
    }
    for (const model of models.slice(0, 8)) {
      signal?.throwIfAborted();
      try {
        await testUnsavedDevelopmentCapability(attempt, model, signal, observed => {
          usage.inputTokens += observed.inputTokens; usage.outputTokens += observed.outputTokens;
          usage.estimated = usage.estimated || observed.estimated;
        });
        return createVerifiedConfig(attempt, catalog, model, usage, Math.max(0, models.length - models.indexOf(model) - 1));
      } catch (error) {
        signal?.throwIfAborted();
        lastFailure = configTestFailure(error, 'test', [config.apiKey]);
        if (['credentials', 'quota', 'budget', 'rate-limit', 'network', 'unknown'].includes(lastFailure.kind)) throw lastFailure;
        if (lastFailure.kind === 'endpoint') break;
      }
    }
    // A usable catalog confirms this protocol; a chat-only model is not a reason to switch protocols.
    if (catalog.length) break;
  }
  if (lastFailure) throw new ConfigTestFailure(lastFailure.kind,
    `${lastFailure.detail}\n每种协议最多测试 8 个候选，未测试的模型未被判定为不可用。`, [config.apiKey]);
  throw new ConfigTestFailure('catalog', '没有找到可测试的模型，请一并粘贴模型名称后重试。');
}
