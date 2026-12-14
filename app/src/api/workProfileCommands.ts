import { compareExchangePersistentItem, flushPersistentKv, readPersistentItem } from './persistentKv';
import { getAgentSettings } from './agentSettings';
import { readUserMemories } from './userMemory';
import { currentPersonalization } from './personalization';
import { backgroundWork } from './backgroundWork';
import { ideModelRouteRevision } from './ideModelRoute';
import { redactCredentialData } from './credentialRedaction';
import { MAX_PROFILE_ARCHIVE_BYTES, MAX_WORK_PROFILES, WORK_PROFILE_CHANGED, WORK_PROFILE_PREFS_KEY,
  checkedProfileIdentity, checkedWorkProfile, profileAgentSettings, profileObject, workProfilePreferences,
  workProfileStore, type ProfileIdentity, type WorkProfile } from './workProfileData';

export type WorkProfileCommand = { command: 'read' } | { command: 'export' }
  | { command: 'create'; name: string; revision: string }
  | { command: 'activate' | 'delete'; id: string | null; revision: string }
  | { command: 'preview'; content: string }
  | { command: 'import'; content: string; revision: string };
export interface WorkProfileSnapshot {
  revision: string; activeId: string | null;
  profiles: Array<{ id: string; name: string; providerId: string; model: string; skills: number; memories: number }>;
  current: { providerId: string; model: string; routeRevision?: string }; content?: string;
  preview?: Array<{ name: string; model: string; skills: number; memories: number }>;
}
export type WorkProfileTransport = (request: WorkProfileCommand) => Promise<WorkProfileSnapshot>;
const identity = (prefs: Record<string, unknown>): ProfileIdentity => checkedProfileIdentity({ providerId: prefs.providerId ?? '',
  model: prefs.model ?? '', personalization: prefs.personalization ?? currentPersonalization() });
function revision(raw: string | null): string {
  let hash = 2166136261;
  for (const char of raw ?? '') { hash = Math.imul(hash ^ char.charCodeAt(0), 16777619); }
  return (hash >>> 0).toString(16) + ':' + (raw?.length ?? 0);
}
function summary(profile: WorkProfile) {
  return { id: profile.id, name: profile.name, providerId: profile.providerId, model: profile.model,
    skills: profile.agent.userSkills.length, memories: profile.memories.length };
}
function archive(content: string): WorkProfile[] {
  if (typeof content !== 'string' || new TextEncoder().encode(content).length > MAX_PROFILE_ARCHIVE_BYTES) {
    throw new Error('画像文件不能超过2MB');
  }
  const value = profileObject(JSON.parse(content));
  if (value.format !== 'codeghost-work-profiles' || value.version !== 1 || !Array.isArray(value.profiles)
    || !value.profiles.length || value.profiles.length > MAX_WORK_PROFILES) { throw new Error('不支持的画像文件或版本'); }
  const profiles = value.profiles.map(checkedWorkProfile);
  if (new Set(profiles.map(item => item.id)).size !== profiles.length) { throw new Error('导入画像身份重复'); }
  return profiles;
}
function notify(prefs: Record<string, unknown>): void {
  if (typeof window === 'undefined') { return; }
  for (const event of [WORK_PROFILE_CHANGED, 'codeghost:agent-settings', 'codeghost:personalization']) {
    window.dispatchEvent(new Event(event));
  }
  window.dispatchEvent(new CustomEvent('codeghost:external-model-preference', { detail: JSON.stringify(prefs) }));
}

async function perform(input: WorkProfileCommand): Promise<WorkProfileSnapshot> {
  await flushPersistentKv();
  const raw = await readPersistentItem(WORK_PROFILE_PREFS_KEY), prefs = workProfilePreferences(raw);
  let store = workProfileStore(prefs);
  const live = identity(prefs);
  store = { ...store, profiles: store.profiles.map(item => item.id === store.activeId ? { ...item, ...live } : item) };
  const snapshot = (): WorkProfileSnapshot => ({ revision: revision(raw), activeId: store.activeId,
    profiles: store.profiles.map(summary), current: { providerId: live.providerId, model: live.model,
      ...(live.providerId && live.model ? { routeRevision: ideModelRouteRevision(live.providerId, live.model) } : {}) } });
  if (input.command === 'read') { return snapshot(); }
  if (input.command === 'preview') { return { ...snapshot(), preview: archive(input.content).map(summary) }; }
  if (input.command === 'export') {
    const original: WorkProfile = checkedWorkProfile({ id: 'default', name: '默认画像', ...live,
      agent: profileAgentSettings(getAgentSettings()), memories: await readUserMemories() });
    const profiles = store.profiles.length ? store.profiles : [original];
    const content = JSON.stringify({ format: 'codeghost-work-profiles', version: 1,
      profiles: redactCredentialData(profiles) }, null, 2);
    archive(content);
    return { ...snapshot(), content };
  }
  if (input.revision !== revision(raw)) { throw new Error('配置已变化，请刷新画像后重试，当前输入已保留'); }
  let nextPrefs = { ...prefs };
  if (input.command === 'create') {
    const profile = checkedWorkProfile({ id: crypto.randomUUID(), name: input.name, ...live,
      agent: profileAgentSettings(getAgentSettings()), memories: await readUserMemories() });
    store.profiles = [...store.profiles, profile];
  } else if (input.command === 'import') {
    const imported = archive(input.content).map(item => ({ ...item, id: crypto.randomUUID() }));
    store.profiles = [...store.profiles, ...imported];
  } else if (input.command === 'delete') {
    if (!input.id || input.id === store.activeId) { throw new Error('请先切换到其他画像，再删除此画像'); }
    if (!store.profiles.some(item => item.id === input.id)) { throw new Error('画像不存在'); }
    store.profiles = store.profiles.filter(item => item.id !== input.id);
  } else if (input.command === 'activate') {
    const target = input.id === null ? store.base ?? live : store.profiles.find(item => item.id === input.id);
    if (!target) { throw new Error('画像不存在'); }
    if (target.providerId && target.model) {
      const { assertEnhancementModelAvailable } = await import('./promptEnhancementSettings');
      await assertEnhancementModelAvailable(target);
    }
    if (store.activeId === null) { store.base = live; }
    store.activeId = input.id;
    store.activation = crypto.randomUUID();
    nextPrefs = { ...prefs, ...checkedProfileIdentity(target), modelSelectionExplicit: Boolean(target.model) };
  } else { throw new Error('画像操作无效'); }
  if (store.profiles.length > MAX_WORK_PROFILES) { throw new Error(`最多保留${MAX_WORK_PROFILES}个本机画像`); }
  nextPrefs.workProfiles = store;
  const saved = await compareExchangePersistentItem(WORK_PROFILE_PREFS_KEY, raw, JSON.stringify(nextPrefs));
  if (!saved.swapped) { throw new Error('画像已在另一端修改，本次操作未覆盖原配置'); }
  notify(nextPrefs);
  return perform({ command: 'read' });
}

/** 本机互斥复用任务屏障；IDE宿主另外按原有写队列拒绝运行中的切换。 */
export const workProfileCommand: WorkProfileTransport = async input => {
  if (['read', 'preview', 'export'].includes(input.command)) { return perform(input); }
  const release = backgroundWork.acquireUpdate();
  try { return await perform(input); } finally { release(); }
};
