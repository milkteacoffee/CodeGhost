import type { AgentSettings } from './agentSettings';
import type { ProjectSkill } from './instructions';
import { builtinSkillDocuments } from './skillRegistry';

export type SkillCatalogFilter = 'all' | 'skills' | 'mcp' | 'user';
export interface SkillCatalogEntry {
  id: string; sourceId: string; name: string; description: string;
  kind: 'builtin' | 'user' | 'project' | 'mcp'; enabled: boolean; content?: string;
}
export const SKILL_KIND_LABELS = { builtin: '内置 Skill', user: '自定义 Skill', project: '项目 Skill', mcp: 'MCP 服务' };

/** 仅投影已有配置；启用与连接状态分开，不读取凭据或启动服务。 */
export function skillCatalogEntries(settings: AgentSettings, project: ProjectSkill[]): SkillCatalogEntry[] {
  return [
    ...builtinSkillDocuments().map(skill => ({ id: 'builtin:' + skill.name, sourceId: skill.name,
      name: /^# (.+)$/m.exec(skill.content)?.[1] || skill.name, description: skill.description,
      content: skill.content, kind: 'builtin' as const,
      enabled: settings.skillsEnabled && !(settings.disabledBuiltinSkills ?? []).includes(skill.name) })),
    ...settings.userSkills.map(skill => ({ id: 'user:' + skill.id, sourceId: skill.id, name: skill.name,
      description: skill.description, kind: 'user' as const, enabled: settings.skillsEnabled && skill.enabled })),
    ...project.map(skill => ({ ...skill, id: 'project:' + skill.name, sourceId: skill.name,
      kind: 'project' as const, enabled: settings.skillsEnabled && settings.autoDiscoverSkills })),
    ...settings.mcpServers.map(server => ({ id: 'mcp:' + server.id, sourceId: server.id, name: server.name,
      description: server.transport === 'stdio' ? '本地 MCP 程序' : `${server.transport.toUpperCase()} · 远程 MCP 服务`,
      kind: 'mcp' as const, enabled: server.enabled })),
  ];
}

export function filterSkillCatalog(entries: SkillCatalogEntry[], filter: SkillCatalogFilter, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return entries.filter(entry => (filter === 'all' || (filter === 'skills' ? entry.kind !== 'mcp' : entry.kind === filter))
    && `${entry.name} ${entry.description} ${SKILL_KIND_LABELS[entry.kind]}`.toLocaleLowerCase().includes(needle));
}

/** 项目技能仍由自动发现统一控制，不伪造不存在的逐技能持久化开关。 */
export function skillCatalogTogglePatch(settings: AgentSettings, entry: SkillCatalogEntry, enabled: boolean): Partial<AgentSettings> {
  if (entry.kind === 'project') throw new Error('项目技能随自动发现统一管理');
  if (entry.kind === 'mcp') return { mcpServers: settings.mcpServers.map(server => server.id === entry.sourceId ? { ...server, enabled } : server) };
  if (!settings.skillsEnabled) throw new Error('请先启用 Skills 总开关');
  if (entry.kind === 'user') return { userSkills: settings.userSkills.map(skill => skill.id === entry.sourceId ? { ...skill, enabled } : skill) };
  const disabled = new Set(settings.disabledBuiltinSkills ?? []);
  if (enabled) disabled.delete(entry.sourceId); else disabled.add(entry.sourceId);
  return { disabledBuiltinSkills: [...disabled] };
}

export function skillCatalogVisual(entry: Pick<SkillCatalogEntry, 'kind' | 'name' | 'description'>) {
  if (entry.kind === 'mcp') return { icon: 'i-service-check', tone: 'violet' };
  const text = `${entry.name} ${entry.description}`;
  if (/\bgit\b|版本控制|提交|分支/i.test(text)) return { icon: 'i-branch', tone: 'green' };
  if (/review|审查|审阅|检查/i.test(text)) return { icon: 'i-search', tone: 'blue' };
  if (/test|测试|验证/i.test(text)) return { icon: 'i-check', tone: 'green' };
  if (/terminal|shell|终端|命令/i.test(text)) return { icon: 'i-terminal', tone: 'violet' };
  if (/browser|浏览器|网页/i.test(text)) return { icon: 'i-globe', tone: 'green' };
  if (/word|docx|文档|pdf/i.test(text)) return { icon: 'i-doc', tone: 'blue' };
  return { icon: 'i-blocks', tone: entry.kind === 'user' ? 'violet' : 'blue' };
}
