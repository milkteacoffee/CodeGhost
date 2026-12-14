import { persistentStorage, readPersistentItem, compareExchangePersistentItem, compareExchangePersistentSnapshot, updatePersistentItem } from './persistentKv';
import { isTauri } from './keyring';
import { parseAgentSettings } from './agentSettings';
import { PROFILE_AGENT_FIELDS, WORK_PROFILE_PREFS_KEY, profileAgentSettings, workProfilePreferences,
  workProfileStore, type WorkProfile, type WorkProfileStore } from './workProfileData';

const AGENT_KEY = 'codeghost.agent-settings.v1';
const MEMORY_KEY = 'codeghost.user-memory.v1';
const scoped = (key: string) => key === AGENT_KEY || key === MEMORY_KEY;
const current = () => workProfileStore(workProfilePreferences(persistentStorage.getItem(WORK_PROFILE_PREFS_KEY)));
export function profileStorageIdentity(prefs?: Record<string, unknown>): string {
  const store = prefs === undefined ? current() : workProfileStore(prefs);
  return JSON.stringify([store.activeId, store.activation ?? '']);
}
function view(key: string, raw: string | null, profile: WorkProfile): string {
  return JSON.stringify(key === MEMORY_KEY ? profile.memories : { ...parseAgentSettings(raw), ...profile.agent });
}
function replace(store: WorkProfileStore, id: string, key: string, value: string): WorkProfileStore {
  return { ...store, profiles: store.profiles.map(item => item.id !== id ? item : key === MEMORY_KEY
    ? { ...item, memories: JSON.parse(value) } : { ...item, agent: profileAgentSettings(parseAgentSettings(value)) }) };
}
function changes(key: string, before: string | null, after: string) {
  if (key === MEMORY_KEY) { return { profile: true, global: false }; }
  const previous = parseAgentSettings(before), next = parseAgentSettings(after);
  const fields = Object.keys(next) as Array<keyof typeof next>;
  const changed = fields.filter(field => JSON.stringify(previous[field]) !== JSON.stringify(next[field]));
  const selected = new Set<string>(PROFILE_AGENT_FIELDS);
  return { profile: changed.some(field => selected.has(field)), global: changed.some(field => !selected.has(field)) };
}
function globalValue(base: string | null, next: string): string {
  return JSON.stringify({ ...parseAgentSettings(next), ...profileAgentSettings(parseAgentSettings(base)) });
}

/** 保存沿用既有持久化队列；画像数据与激活指针始终位于同一偏好文档。 */
function setItem(key: string, value: string): void {
  if (!scoped(key)) { persistentStorage.setItem(key, value); return; }
  const store = current(), profile = store.profiles.find(item => item.id === store.activeId);
  if (!profile) { persistentStorage.setItem(key, value); return; }
  const base = persistentStorage.getItem(key), changed = changes(key, view(key, base, profile), value);
  if (changed.profile && changed.global) { throw new Error('请分别保存画像偏好和全局能力配置'); }
  if (changed.global) { persistentStorage.setItem(key, globalValue(base, value)); return; }
  if (!changed.profile) { return; }
  updatePersistentItem(WORK_PROFILE_PREFS_KEY, raw => {
    const prefs = workProfilePreferences(raw), latest = workProfileStore(prefs);
    if (latest.activeId !== profile.id || latest.activation !== store.activation
      || JSON.stringify(latest.profiles.find(item => item.id === profile.id)) !== JSON.stringify(profile)) {
      throw new Error('画像已变化，当前草稿保留，请重新读取');
    }
    return JSON.stringify({ ...prefs, workProfiles: replace(latest, profile.id, key, value) });
  });
}

export const profileStorage = { getItem(key: string): string | null {
  if (!scoped(key)) { return persistentStorage.getItem(key); }
  const store = current(), profile = store.profiles.find(item => item.id === store.activeId);
  return profile ? view(key, persistentStorage.getItem(key), profile) : persistentStorage.getItem(key);
}, setItem };

/** 绑定开始编辑时的画像；即使发生切换也不会把旧请求写入新的画像。 */
export function profileStorageScope(key: string) {
  const initial = scoped(key) ? current() : undefined;
  const id = initial?.activeId ?? null;
  const assertScope = (store: WorkProfileStore) => {
    if (store.activeId !== id || store.activation !== initial?.activation) {
      throw new Error('工作画像已切换，当前修改未写入，请重新读取');
    }
  };
  return {
    async read(): Promise<string | null> {
      if (!scoped(key)) { return readPersistentItem(key); }
      const prefs = workProfilePreferences(await readPersistentItem(WORK_PROFILE_PREFS_KEY)), store = workProfileStore(prefs);
      assertScope(store);
      const base = await readPersistentItem(key), profile = store.profiles.find(item => item.id === id);
      return profile ? view(key, base, profile) : base;
    },
    async exchange(expected: string | null, next: string) {
      if (!scoped(key)) { return compareExchangePersistentItem(key, expected, next); }
      const raw = await readPersistentItem(WORK_PROFILE_PREFS_KEY), prefs = workProfilePreferences(raw), store = workProfileStore(prefs);
      assertScope(store);
      const base = await readPersistentItem(key), profile = store.profiles.find(item => item.id === id);
      if (!profile) {
        return isTauri() ? compareExchangePersistentSnapshot(key, expected, next, [{ key: WORK_PROFILE_PREFS_KEY, expected: raw }])
          : compareExchangePersistentItem(key, expected, next);
      }
      const before = view(key, base, profile);
      if (before !== expected) { return { swapped: false, currentValue: before }; }
      const changed = changes(key, before, next);
      if (changed.global && changed.profile) { throw new Error('请分别保存画像偏好和全局能力配置'); }
      if (changed.global) {
        const saved = isTauri() ? await compareExchangePersistentSnapshot(key, base, globalValue(base, next), [{ key: WORK_PROFILE_PREFS_KEY, expected: raw }])
          : await compareExchangePersistentItem(key, base, globalValue(base, next));
        return { swapped: saved.swapped, currentValue: saved.swapped ? next : view(key, saved.currentValue, profile) };
      }
      const saved = await compareExchangePersistentItem(WORK_PROFILE_PREFS_KEY, raw,
        JSON.stringify({ ...prefs, workProfiles: replace(store, profile.id, key, next) }));
      return { swapped: saved.swapped, currentValue: saved.swapped ? next : before };
    },
  };
}
export const readProfileItem = (key: string) => profileStorageScope(key).read();
export const compareExchangeProfileItem = (key: string, expected: string | null, next: string) => profileStorageScope(key).exchange(expected, next);
