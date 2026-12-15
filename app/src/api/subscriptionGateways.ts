import { getProviderOverride, saveProviderOverride, type ModelProtocol } from './providerConfigStore';
import { createCustomRelay, listCustomRelayIds } from './providerKeyGroups';

export const subscriptionGateways = [
  { id: 'cockpit', name: 'Cockpit Tools', protocol: 'responses' },
  { id: 'trae', name: 'TRAE', protocol: 'openai' },
  { id: 'zcode', name: 'ZCode', protocol: 'openai' },
  { id: 'other', name: '其他订阅网关', protocol: 'openai' },
] as const satisfies readonly { id: string; name: string; protocol: ModelProtocol }[];
export type SubscriptionGateway = typeof subscriptionGateways[number]['id'];

// 保留旧连接的类型信息。桌面只投影预设，切换分类不创建连接。
export const desktopGatewayPresets = subscriptionGateways.filter(entry => entry.id !== 'zcode');

export function findSubscriptionGateway(kind: SubscriptionGateway) {
  return listCustomRelayIds().find(id => {
    const saved = getProviderOverride(id);
    return !saved.parentProviderId && saved.subscriptionGateway === kind;
  });
}

export function openSubscriptionGateway(kind: SubscriptionGateway): string {
  const preset = subscriptionGateways.find(entry => entry.id === kind);
  if (!preset) throw new Error('未知订阅网关');
  const existing = findSubscriptionGateway(kind);
  if (existing) return existing;
  const id = createCustomRelay();
  saveProviderOverride(id, { displayName: preset.name, protocol: preset.protocol,
    subscriptionGateway: kind, nativeOutput: true, enabled: false });
  return id;
}

export function gatewayAddress(value: string, kind?: SubscriptionGateway): { base: string; local: boolean } {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('请填写有效的订阅网关地址'); }
  if (url.username || url.password || /[?#\\]/.test(value) || !['https:', 'http:'].includes(url.protocol)) {
    throw new Error('订阅网关地址不能包含凭据、查询参数或片段');
  }
  if (url.hostname === 'localhost' && url.protocol === 'http:') url.hostname = '127.0.0.1';
  if (kind === 'cockpit') {
    // 支持服务根地址和完整调用地址，保留反向代理的路径前缀。
    const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|models|messages)$/, '');
    url.pathname = path || '/v1';
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (!local && url.protocol !== 'https:') throw new Error('远程订阅网关必须使用 HTTPS');
  return { base: url.href.replace(/\/+$/, ''), local };
}
