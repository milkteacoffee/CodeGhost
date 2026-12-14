export const SHARED_STORAGE_KEYS = ['codeghost.provider-config.v1', 'codeghost.prefs.v1', 'codeghost.sessions'] as const;
export type SharedStorageKey = typeof SHARED_STORAGE_KEYS[number];
export interface SharedStorageEntry {
  key: SharedStorageKey; revision: string; changed: boolean; value?: string | null; error?: string;
}

/** 原生快照只接受固定共享键和内容修订，历史正文允许延后读取。 */
export function checkedSharedStorageSnapshot(value: unknown): SharedStorageEntry[] {
  if (!Array.isArray(value) || value.length !== SHARED_STORAGE_KEYS.length) throw new Error('共享同步回执格式无效');
  const keys = new Set<string>();
  for (const item of value) {
    if (!item || !SHARED_STORAGE_KEYS.includes(item.key) || keys.has(item.key) || typeof item.changed !== 'boolean'
      || typeof item.revision !== 'string' || typeof item.error !== 'undefined' && typeof item.error !== 'string'
      || !item.error && !/^(?:absent|[a-f0-9]{64})$/.test(item.revision)
      || Object.hasOwn(item, 'value') && item.value !== null && typeof item.value !== 'string'
      || (!item.changed || item.error) && Object.hasOwn(item, 'value')
      || item.error && !item.changed
      || item.changed && !item.error && item.key !== 'codeghost.sessions' && !Object.hasOwn(item, 'value')) {
      throw new Error('共享同步回执格式无效');
    }
    keys.add(item.key);
  }
  return SHARED_STORAGE_KEYS.map(key => value.find(item => item.key === key) as SharedStorageEntry);
}
