import { PROVIDERS, providerById } from '../data/providers';
import { getModelCredential, listConfiguredProviders } from './keyring';
import { endpointConfigurationError, getConfiguredModels, getEffectiveEndpoint, getProviderOverride, isProviderConnectionComplete, listCustomRelayIds } from './providerConfig';
import { testProviderConnection } from './chat';
import { presentConfigFailure } from './configFailurePresentation';
import { hasModelAccess } from './providerConfig';

/** 输出明确投影，不序列化含 URL、鉴权头的完整供应商配置或上游错误正文。 */
export async function cliProvider(operation: string, id?: string) {
  const ids = [...new Set([...PROVIDERS.map(provider => provider.id), ...listCustomRelayIds()])];
  if (operation !== 'list' && operation !== 'test' || operation === 'test' && (!id || !ids.includes(id))) {
    return { success: false, exitCode: 2, error: '供应商操作或 ID 无效' };
  }
  const configured = await listConfiguredProviders(operation === 'test' ? [id!] : ids);
  if (operation === 'list') {
    const providers = await Promise.all(configured.map(async providerId => {
      const apiKey = await getModelCredential(providerId);
      return {
        id: providerId, models: getConfiguredModels(providerById(providerId)),
        enabled: getProviderOverride(providerId).enabled !== false,
        connectionComplete: isProviderConnectionComplete(providerId, Boolean(apiKey), apiKey),
      };
    }));
    return { success: true, exitCode: 0, providers,
      note: '列出已设凭据的供应商和已配置的本机 Ollama，连接状态需单独测试。未发送模型请求。' };
  }
  if (!configured.includes(id!) || !isProviderConnectionComplete(id!, true)) {
    return { success: false, exitCode: 3, error: '供应商凭据、地址或模型配置不完整' };
  }
  const apiKey = await getModelCredential(id!);
  if (!hasModelAccess(id!, apiKey)) return { success: false, exitCode: 3, requests: 0, error: '供应商凭据、地址或模型配置不完整' };
  if (!getEffectiveEndpoint(id!, apiKey)) {
    const failure = presentConfigFailure(new Error(endpointConfigurationError(id!, apiKey)));
    return { success: false, exitCode: 3, requests: 0, id,
      error: failure.summary, failure: { kind: failure.kind, action: failure.action, label: failure.label },
      note: '连接配置未通过本机检查，未发送模型请求。' };
  }
  const model = getConfiguredModels(providerById(id!))[0];
  let requests = 0;
  try {
    await testProviderConnection(id!, model, AbortSignal.timeout(30_000), () => { requests++; });
    return { success: true, exitCode: 0, id, model, requests,
      note: '已完成单供应商小额连接探测，不代表项目开发或工具调用已验证。' };
  } catch (error) {
    // 只返回固定文案与分类枚举；detail 可能含上游正文，即使脱敏也不进入 CLI 输出。
    const failure = presentConfigFailure(error);
    return { success: false, exitCode: 4, id, model, requests,
      error: failure.summary,
      failure: { kind: failure.kind, action: failure.action, label: failure.label },
      note: '未切换供应商；未输出上游正文、地址或鉴权信息。连接探测不代表开发验收。' };
  }
}
