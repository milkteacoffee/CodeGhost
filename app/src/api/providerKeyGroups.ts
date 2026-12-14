import { providerById } from '../data/providers';
import { getProviderOverride, readProviderStore, saveProviderOverride } from './providerConfigStore';

export const DEFAULT_KEY_GROUP_NAME = '默认分组';
export const MAX_KEY_GROUP_NAME_LENGTH = 64;

export interface ProviderConnectionGroup {
  providerId: string;
  connectionIds: string[];
}

export function getProviderRootId(providerId: string): string {
  return readProviderStore().providers[providerId]?.parentProviderId || providerId;
}

export function getProviderName(providerId: string): string {
  const rootId = getProviderRootId(providerId);
  const provider = providerById(rootId);
  const override = getProviderOverride(rootId);
  const known = provider.id === rootId
    && (!rootId.startsWith('oneapi-') || Object.hasOwn(readProviderStore().providers, rootId));
  return override.displayName || (known ? provider.name : rootId);
}

export function getKeyGroupName(providerId: string): string {
  return getProviderOverride(providerId).groupName || DEFAULT_KEY_GROUP_NAME;
}

export function listCustomRelayIds(): string[] {
  const ids = Object.keys(readProviderStore().providers).filter(id => id.startsWith('oneapi-'));
  return ['oneapi', ...ids];
}

export function listRelayGroupIds(providerId: string): string[] {
  const store = readProviderStore();
  const rootId = store.providers[providerId]?.parentProviderId || providerId;
  return [rootId, ...Object.keys(store.providers).filter(id => store.providers[id].parentProviderId === rootId)];
}

export function getProviderConnectionName(providerId: string): string {
  const name = getProviderName(providerId);
  return listRelayGroupIds(providerId).length > 1 ? name + ' · ' + getKeyGroupName(providerId) : name;
}

export function groupProviderConnections(providerIds: string[]): ProviderConnectionGroup[] {
  const groups = new Map<string, ProviderConnectionGroup>();
  for (const connectionId of new Set(providerIds)) {
    const providerId = getProviderRootId(connectionId);
    const group = groups.get(providerId) ?? { providerId, connectionIds: [] };
    group.connectionIds.push(connectionId);
    groups.set(providerId, group);
  }
  return [...groups.values()];
}

export function validateKeyGroupName(providerId: string, value: string): string {
  const name = value.trim();
  if (!name || name.length > MAX_KEY_GROUP_NAME_LENGTH) {
    throw new Error('密钥分组名称须为 1～64 个字符');
  }
  const duplicate = listRelayGroupIds(providerId).some(id => id !== providerId
    && getKeyGroupName(id).toLocaleLowerCase() === name.toLocaleLowerCase());
  if (duplicate) throw new Error('同一供应商内的密钥分组名称不能重复');
  return name;
}

export function createCustomRelay(): string {
  const id = 'oneapi-' + crypto.randomUUID();
  saveProviderOverride(id, { displayName: '自定义中转站', enabled: false });
  return id;
}

export function createRelayGroup(providerId: string): string {
  const rootId = getProviderRootId(providerId);
  const root = providerById(rootId);
  if (root.id !== rootId || root.type !== 'relay') throw new Error('仅中转站支持密钥分组');
  if (!getProviderOverride(rootId).baseUrl?.trim()) {
    throw new Error('请先保存中转站的 Base URL 和默认密钥配置，再新增密钥分组');
  }
  const names = new Set(listRelayGroupIds(rootId).map(getKeyGroupName));
  let ordinal = 2;
  while (names.has('分组 ' + ordinal)) ordinal += 1;
  const groupName = '分组 ' + ordinal;
  const id = 'oneapi-' + crypto.randomUUID();
  saveProviderOverride(id, { parentProviderId: rootId, groupName,
    displayName: getProviderName(rootId) + ' · ' + groupName, enabled: false, models: [] });
  return id;
}
