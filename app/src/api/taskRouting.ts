import { getConfiguredModels, getModelRoutingConfig, getProviderOverride, type ModelRouteTarget, type ModelRoutingConfig } from './providerConfig';
import { providerById } from '../data/providers';
import { declaredCapabilityMismatch, type RequestNeeds } from './providerCapability';
import { isReadOnlyTool } from './tools';
import { AGENT_TOOL_DEFINITIONS } from './toolSchemas';
import type { EconomyUpgradeRoute } from './providerFailover';
import { isLocalModelProvider } from './localModelServices';
export type TaskClass = 'plan' | 'edit' | 'inspect' | 'summarize' | 'classify';
export type ModelClass = 'strong' | 'mid' | 'cheap' | 'embed';
export const DEFAULT_TASK_ROUTE: Record<TaskClass, ModelClass> = { plan: 'strong', edit: 'mid', inspect: 'cheap', summarize: 'cheap', classify: 'cheap' };
export function taskModel(task: TaskClass, fallback: ModelRouteTarget): ModelRouteTarget {
  if (isLocalModelProvider(fallback.providerId)) return fallback;
  const config = getModelRoutingConfig();
  if (DEFAULT_TASK_ROUTE[task] === 'cheap') return config.cheapModel || fallback;
  if (config.strategy !== 'architect-executor') return fallback;
  return (task === 'plan' ? config.architect : config.executor) || fallback;
}

export interface ReadOnlyRouteDecision {
  target: ModelRouteTarget;
  tier: 'cheap' | 'selected';
  reason: string;
}
/** Conservative opt-in routing, based on actual tool authority and declared capabilities, not prompt text. */
export function selectReadOnlyModel(input: {
  fallback: ModelRouteTarget; allowedTools?: readonly string[]; mode?: string;
  useSelectedModel?: boolean; isSubAgent?: boolean; needs: RequestNeeds | ((target: ModelRouteTarget) => RequestNeeds);
}, config: ModelRoutingConfig = getModelRoutingConfig()): ReadOnlyRouteDecision {
  const keep = (reason: string): ReadOnlyRouteDecision => ({ target: input.fallback, tier: 'selected', reason });
  if (isLocalModelProvider(input.fallback.providerId)) return keep('本地模型沿用已选本机服务');
  if (config.readOnlyEconomyEnabled !== true) return keep('只读经济路由未开启');
  if (input.useSelectedModel) return keep('本次已手动锁定模型');
  if (input.isSubAgent) return keep('子任务沿用原有独立路由');
  if (input.mode === 'plan' || config.strategy !== 'standard') return keep('计划或多模型分工沿用已选阶段模型');
  const known = new Set(AGENT_TOOL_DEFINITIONS.map(tool => tool.name));
  if (!input.allowedTools?.length || !input.allowedTools.every(name => known.has(name) && isReadOnlyTool(name))) {
    return keep('没有明确的全只读工具白名单，沿用原模型');
  }
  const target = config.cheapModel;
  if (!target) return keep('未配置经济模型');
  const provider = providerById(target.providerId);
  if (provider.id !== target.providerId || getProviderOverride(target.providerId).enabled === false
    || !getConfiguredModels(provider).includes(target.model)) return keep('经济模型未启用或已不在配置模型列表');
  if (target.providerId === input.fallback.providerId && target.model === input.fallback.model) return keep('当前模型就是配置的经济模型');
  const needs = typeof input.needs === 'function' ? input.needs(target) : input.needs;
  const mismatch = declaredCapabilityMismatch(target, needs);
  if (mismatch) return keep(`经济模型能力不满足：${mismatch}`);
  return { target, tier: 'cheap', reason: '明确只读工具范围，经济模型已声明支持本次工具和输入能力；价格由配置决定，未保证更便宜' };
}

export function selectEconomyUpgrade(decision: ReadOnlyRouteDecision, original: ModelRouteTarget,
  config: ModelRoutingConfig = getModelRoutingConfig()): EconomyUpgradeRoute | undefined {
  if (decision.tier !== 'cheap' || config.strategy !== 'standard' || config.readOnlyEconomyEnabled !== true
    || config.readOnlyEconomyUpgradeEnabled !== true || decision.target.providerId !== original.providerId
    || decision.target.model === original.model) return undefined;
  const provider = providerById(original.providerId);
  if (provider.id !== original.providerId || getProviderOverride(original.providerId).enabled === false
    || !getConfiguredModels(provider).includes(original.model)) return undefined;
  return { from: { ...decision.target }, to: { ...original } };
}
