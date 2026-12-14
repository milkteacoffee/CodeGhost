import type { AgentOptions } from './agentTypes';
import type { ResolvedProfile } from './subAgentProfiles';
import { getModelRoutingConfig, type ModelRouteTarget } from './providerConfig';
import { getModelCapabilities } from './providerCapability';
import { isLocalModelProvider } from './localModelServices';
import { validPlanPath } from './planContracts';

/** 仅识别可作为轻量文档处理的文本文件；代码/构建配置不据档位名称进入经济路由。 */
export function lightDocumentPath(path: string): boolean {
  return validPlanPath(path) && /\.(?:md|markdown|txt|rst|adoc)$/i.test(path)
    && !/(?:^|\/)(?:cmakelists|requirements|constraints)\.txt$/i.test(path);
}

/** 主模型选定与子模型分工是两件事；只使用用户配置，不猜模型、不自动升级。 */
export function subAgentModelOptions(parent: AgentOptions, write: boolean, profile?: ResolvedProfile): Partial<AgentOptions> {
  const explicit = Boolean(profile?.providerId || profile?.model);
  const lightRead = !write && (!profile || profile.profileId === 'research' || profile.profileId === 'docs');
  const lightWrite = write && profile?.profileId === 'docs' && Boolean(parent.subAgentPaths?.length)
    && parent.subAgentPaths!.every(lightDocumentPath);
  const economy = !explicit && (lightRead || lightWrite) ? getModelRoutingConfig().cheapModel : undefined;
  const target: ModelRouteTarget | undefined = explicit
    ? { providerId: profile!.providerId || parent.providerId, model: profile!.model || parent.model } : economy;
  if (!target) return profile?.reasoningLevel ? { reasoningLevel: profile.reasoningLevel } : {};
  if (isLocalModelProvider(parent.providerId) && !isLocalModelProvider(target.providerId)) return {};
  const context = getModelCapabilities(target).contextTokens;
  return { ...target,
    apiKey: target.providerId === parent.providerId ? parent.apiKey : undefined,
    reasoningLevel: profile?.reasoningLevel ?? (economy ? undefined : parent.reasoningLevel),
    maxContextTokens: context ? Math.min(parent.maxContextTokens ?? context, context) : parent.maxContextTokens };
}
