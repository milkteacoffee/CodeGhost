import { getProviderOverride, saveProviderOverride, type ModelProtocol, type ProviderOverride } from './providerConfigStore';
import { createCustomRelay, listCustomRelayIds, listRelayGroupIds } from './providerKeyGroups';
import type { ModelRoutingConfig } from './providerConfig';

export const subscriptionGateways = [
  { id: 'cockpit', name: 'Cockpit Tools', protocol: 'responses' },
  { id: 'trae', name: 'TRAE', protocol: 'openai' },
  { id: 'zcode', name: 'ZCode', protocol: 'openai' },
  { id: 'other', name: '其他订阅网关', protocol: 'openai' },
] as const satisfies readonly { id: string; name: string; protocol: ModelProtocol }[];
export type SubscriptionGateway = typeof subscriptionGateways[number]['id'];

// 保留旧连接的类型信息。桌面只投影预设，切换分类不创建连接。
export const desktopGatewayPresets = subscriptionGateways.filter(entry => entry.id === 'cockpit' || entry.id === 'trae');

// 旧版点开“其他订阅网关”即写入空记录。仅在桌面列表隐藏，不删除连接或改写引用。
export function isUnusedGatewayPlaceholder(id: string, saved: ProviderOverride, hasKey: boolean | undefined,
  routing: ModelRoutingConfig, endpoints: readonly { providerId?: string }[], activeProviderId: string): boolean {
  if (saved.subscriptionGateway !== 'other' || !id.startsWith('oneapi-') || hasKey !== false || id === activeProviderId) return false;
  const { displayName, enabled, protocol, nativeOutput, subscriptionGateway, ...extra } = saved;
  const preset = subscriptionGateways.find(item => item.id === subscriptionGateway)!;
  if (displayName && displayName !== preset.name || enabled || protocol && protocol !== preset.protocol
    || nativeOutput === false || Object.keys(extra).length) return false;
  return listRelayGroupIds(id).length === 1 && !endpoints.some(item => item.providerId === id)
    && !routing.providerOrder.includes(id) && !Object.hasOwn(routing.modelOrder, id)
    && ![routing.architect, routing.executor, routing.cheapModel].some(target => target?.providerId === id);
}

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
