import { getProviderOverride } from '../providerConfigStore';
import type { GenerationEndpoint } from './types';

const snapshots = new WeakMap<GenerationEndpoint, Record<string, string>>();

function currentHeaders(endpoint: GenerationEndpoint): Record<string, string> {
  return { ...(endpoint.providerId ? getProviderOverride(endpoint.providerId).headers : {}) };
}

export function captureGenerationHeaders(endpoint: GenerationEndpoint): void {
  snapshots.set(endpoint, currentHeaders(endpoint));
}

export function generationConnectionHeaders(endpoint: GenerationEndpoint): Record<string, string> {
  const current = currentHeaders(endpoint);
  const snapshot = snapshots.get(endpoint);
  if (snapshot && JSON.stringify(snapshot) !== JSON.stringify(current)) {
    throw new Error('模型连接请求头配置已变化，请重新确认；未发送付费请求');
  }
  return snapshot ?? current;
}
