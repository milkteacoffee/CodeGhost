import { providerFetch } from '../chat';
import { getApiKey } from '../keyring';
import { generationCredentialId, validateGenerationEndpoint } from './registry';
import type { GenerationEndpoint } from './types';

export async function probeGenerationConnection(input: GenerationEndpoint, signal?: AbortSignal): Promise<string> {
  const endpoint = validateGenerationEndpoint(input);
  const key = await getApiKey(generationCredentialId(endpoint));
  if (!key) throw new Error('生成凭据未配置；未发送请求');
  const deadline = AbortSignal.timeout(15000);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const auth = ['gemini-image', 'gemini-content-image'].includes(endpoint.shape) ? 'x-goog-api-key' : endpoint.custom?.auth || 'bearer';
  const headers = auth === 'bearer' ? { Authorization: `Bearer ${key}` } : { [auth]: key };
  const response = await providerFetch(`${endpoint.baseUrl}/models`, { method: 'GET', headers, signal: requestSignal, redirect: 'error' }, { replay: false, binary: true, insecureHttpOrigin: endpoint.insecureHttpOrigin, timeoutMs: 15000 });
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) throw new Error(`连接返回HTTP ${response.status}：凭据或权限未通过；未生成素材`);
  return `已收到HTTP ${response.status}；仅探测模型目录连通性${response.ok ? '' : '（该端点可能不提供模型目录）'}。未调用付费生成，不能据此确认生成能力或额度，verified仍为false。`;
}
