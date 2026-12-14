import { checkedPersonalization, type Personalization } from './personalization';
import type { AgentSettings } from './agentSettings';
import type { UserMemory } from './userMemory';

export const WORK_PROFILE_PREFS_KEY = 'codeghost.prefs.v1';
export const WORK_PROFILE_CHANGED = 'codeghost:work-profile';
export const MAX_WORK_PROFILES = 16;
export const MAX_PROFILE_ARCHIVE_BYTES = 2 * 1024 * 1024;
export const PROFILE_AGENT_FIELDS = ['skillsEnabled', 'autoDiscoverSkills', 'disabledBuiltinSkills', 'userSkills',
  'commandsEnabled', 'userCommands', 'customAgents', 'outputStyleId', 'customOutputStyles'] as const;
export type ProfileAgentSettings = Pick<AgentSettings, typeof PROFILE_AGENT_FIELDS[number]>;
export interface ProfileIdentity { providerId: string; model: string; personalization: Personalization }
export interface WorkProfile extends ProfileIdentity {
  id: string; name: string; agent: ProfileAgentSettings; memories: UserMemory[];
}
export interface WorkProfileStore { version: 1; activeId: string | null; profiles: WorkProfile[]; base?: ProfileIdentity; activation?: string }

/** 画像只收录工作配置；连接凭据、系统权限、会话和项目记忆继续由原有存储拥有。 */
export function profileAgentSettings(value: AgentSettings): ProfileAgentSettings {
  return Object.fromEntries(PROFILE_AGENT_FIELDS.map(key => [key, value[key]])) as unknown as ProfileAgentSettings;
}

export function profileObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { throw new Error('画像配置格式无效'); }
  return value as Record<string, unknown>;
}
function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
    throw new Error('画像字段超出限制或格式无效');
  }
  return value;
}
function list(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) { throw new Error('画像列表超出限制或格式无效'); }
  return value;
}
function entries(value: unknown, fields: Record<string, number>, maximum: number): Record<string, unknown>[] {
  const items = list(value, maximum).map(item => {
    const record = profileObject(item);
    for (const [key, limit] of Object.entries(fields)) { text(record[key], limit); }
    if (typeof record.enabled !== 'boolean' || !record.id) { throw new Error('画像条目状态无效'); }
    return record;
  });
  if (new Set(items.map(item => item.id)).size !== items.length) { throw new Error('画像条目身份重复'); }
  return items;
}
export function checkedProfileIdentity(value: unknown): ProfileIdentity {
  const source = profileObject(value);
  const providerId = text(source.providerId, 256), model = text(source.model, 256);
  if (providerId && !/^[a-zA-Z0-9_-]+$/.test(providerId) || /[\r\n]/.test(model)) { throw new Error('画像模型身份无效'); }
  return { providerId, model, personalization: checkedPersonalization(source.personalization) };
}

/** 导入采用显式字段白名单，未知可执行配置及凭据字段不会进入本机设置。 */
export function checkedWorkProfile(value: unknown): WorkProfile {
  const source = profileObject(value), agent = profileObject(source.agent);
  const id = text(source.id, 120), name = text(source.name, 60).trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(id) || !name || /[\r\n]/.test(name)
    || Object.keys(agent).some(key => !(PROFILE_AGENT_FIELDS as readonly string[]).includes(key))) {
    throw new Error('画像名称、身份或配置字段无效');
  }
  for (const key of ['skillsEnabled', 'autoDiscoverSkills', 'commandsEnabled']) {
    if (typeof agent[key] !== 'boolean') { throw new Error('画像技能开关无效'); }
  }
  const disabledBuiltinSkills = list(agent.disabledBuiltinSkills, 80).map(item => text(item, 80));
  const userSkills = entries(agent.userSkills, { id: 120, name: 120, description: 1000, instructions: 20000 }, 100)
    .map(item => ({ id: String(item.id), name: String(item.name), description: String(item.description),
      instructions: String(item.instructions), enabled: item.enabled as boolean,
      ...(item.workspaceKey === undefined ? {} : { workspaceKey: text(item.workspaceKey, 512) }) }));
  const userCommands = entries(agent.userCommands, { id: 120, name: 120, description: 1000, prompt: 20000 }, 100)
    .map(item => ({ id: String(item.id), name: String(item.name), description: String(item.description),
      prompt: String(item.prompt), enabled: item.enabled as boolean }));
  const customAgents = list(agent.customAgents, 100).map(item => {
    const record = profileObject(item);
    for (const key of ['id', 'name', 'description', 'instructions', 'providerId', 'model']) {
      text(record[key], key === 'instructions' ? 20000 : 1000);
    }
    if (typeof record.enabled !== 'boolean' || typeof record.subagentEnabled !== 'boolean'
      || !Number.isInteger(record.subagentMaxRounds) || Number(record.subagentMaxRounds) < 1 || Number(record.subagentMaxRounds) > 8
      || !['inherit', '低', '中', '高', '超高', '最高', '极限'].includes(String(record.reasoningLevel))) {
      throw new Error('画像子Agent配置无效');
    }
    const arrays = Object.fromEntries(['allowedTools', 'skillIds', 'mcpServerIds'].map(key => [key, list(record[key], 100).map(entry => text(entry, 256))]));
    return { id: record.id, name: record.name, description: record.description, instructions: record.instructions,
      providerId: record.providerId, model: record.model, reasoningLevel: record.reasoningLevel, enabled: record.enabled,
      subagentEnabled: record.subagentEnabled, subagentMaxRounds: record.subagentMaxRounds, ...arrays } as unknown as AgentSettings['customAgents'][number];
  });
  const customOutputStyles = list(agent.customOutputStyles, 32).map(item => {
    const record = profileObject(item);
    return { id: text(record.id, 120), name: text(record.name, 120), description: text(record.description, 1000), prompt: text(record.prompt, 6000) };
  });
  const memories = entries(source.memories, { id: 120, title: 80, content: 600, createdAt: 80, updatedAt: 80 }, 48)
    .map(item => {
      if (!['preference', 'environment', 'convention'].includes(String(item.kind)) || !Number.isSafeInteger(item.rev)
        || Number(item.rev) < 0 || item.pinned !== undefined && typeof item.pinned !== 'boolean') { throw new Error('画像记忆格式无效'); }
      return { id: item.id, title: item.title, content: item.content, kind: item.kind, enabled: item.enabled,
        createdAt: item.createdAt, updatedAt: item.updatedAt, rev: item.rev,
        ...(item.pinned === undefined ? {} : { pinned: item.pinned }) } as UserMemory;
    });
  return { id, name, ...checkedProfileIdentity(source), memories,
    agent: { skillsEnabled: agent.skillsEnabled as boolean, autoDiscoverSkills: agent.autoDiscoverSkills as boolean,
      commandsEnabled: agent.commandsEnabled as boolean, disabledBuiltinSkills, userSkills, userCommands, customAgents,
      outputStyleId: text(agent.outputStyleId, 120), customOutputStyles } };
}

export function workProfilePreferences(raw: string | null): Record<string, unknown> {
  return profileObject(JSON.parse(raw ?? '{}'));
}
export function workProfileStore(prefs: Record<string, unknown>): WorkProfileStore {
  if (prefs.workProfiles === undefined) { return { version: 1, activeId: null, profiles: [] }; }
  const value = profileObject(prefs.workProfiles);
  const profiles = list(value.profiles, MAX_WORK_PROFILES).map(checkedWorkProfile);
  if (value.version !== 1 || value.activeId !== null && !profiles.some(item => item.id === value.activeId)
    || new Set(profiles.map(item => item.id)).size !== profiles.length) { throw new Error('本机画像存储无效，原数据已保留'); }
  return { version: 1, activeId: value.activeId as string | null, profiles,
    ...(value.activation === undefined ? {} : { activation: text(value.activation, 120) }),
    ...(value.base === undefined ? {} : { base: checkedProfileIdentity(value.base) }) };
}
