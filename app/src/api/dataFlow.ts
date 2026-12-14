import { compareExchangePersistentItem, persistentStorage, readPersistentItem } from './persistentKv';
const KEY = 'codeghost.model-egress.v1';
export const DATA_POLICY_CHANGED = 'codeghost:model-egress-changed';
export function localModelsOnly(): boolean { const value=persistentStorage.getItem(KEY); return value!==null && value!=='selected-provider'; }
export function setLocalModelsOnly(enabled: boolean) {
  persistentStorage.setItem(KEY, enabled ? 'local-only' : 'selected-provider');
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DATA_POLICY_CHANGED));
}
export interface ModelEgressPolicy { enabled: boolean; revision: string | null }
export interface ModelEgressTransport {
  load(): Promise<ModelEgressPolicy>;
  save(enabled: boolean, expected: ModelEgressPolicy): Promise<ModelEgressPolicy>;
}
export const modelEgressTransport: ModelEgressTransport = {
  async load() {
    const revision = await readPersistentItem(KEY);
    return { enabled: revision !== null && revision !== 'selected-provider', revision };
  },
  async save(enabled, expected) {
    if (typeof enabled !== 'boolean' || !expected || !(expected.revision === null || typeof expected.revision === 'string')) {
      throw new Error('模型连接限制格式无效');
    }
    const revision = enabled ? 'local-only' : 'selected-provider';
    const result = await compareExchangePersistentItem(KEY, expected.revision, revision);
    if (!result.swapped) throw new Error('连接限制已在其他窗口修改，请重新读取后重试');
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(DATA_POLICY_CHANGED));
    return { enabled, revision };
  },
};
/** Loopback is an address fact, not a guarantee about the service's own forwarding. */
export function modelDataDestination(endpoint: string): { kind: 'loopback' | 'remote' | 'unknown'; host: string } {
  try {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return { kind: 'unknown', host: '' };
    return { kind: ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ? 'loopback' : 'remote', host: url.host };
  } catch { return { kind: 'unknown', host: '' }; }
}
export function assertModelEgress(endpoint: string) {
  if (localModelsOnly() && modelDataDestination(endpoint).kind !== 'loopback') {
    throw new Error('LOCAL_MODEL_ONLY: 已启用模型仅连接本机，远程请求及故障切换已拦截。请到“设置 → 安全与权限”调整连接限制。');
  }
}
