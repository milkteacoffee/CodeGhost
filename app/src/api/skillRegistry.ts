import catalog from '../data/builtinSkills.generated.json';
import type { AgentSettings, UserSkill } from './agentSettings';
import { projectMemoryWorkspaceKey } from './projectMemory';
import { formatSkillForModel, listProjectSkills, readProjectSkill, readSkillResource, type ProjectSkill } from './instructions';

type SkillSettings = Pick<AgentSettings, 'skillsEnabled' | 'autoDiscoverSkills' | 'disabledBuiltinSkills' | 'userSkills'>;
export interface AvailableSkill extends ProjectSkill { kind: 'user' | 'project' | 'builtin' }
const skillKey = (name: string) => name.trim().toLocaleLowerCase();
const metadataText = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const escapeText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function userSkillInScope(skill: UserSkill, workspacePath?: string): boolean {
  return !skill.workspaceKey || Boolean(workspacePath) && skill.workspaceKey === projectMemoryWorkspaceKey(workspacePath!);
}

export function builtinSkillDocuments() {
  return catalog.map(skill => ({ ...skill, resources: [...skill.resources], resourceContents: { ...skill.resourceContents } }));
}

export function availableSkillMetadata(settings: SkillSettings, project: ProjectSkill[] = [], workspacePath?: string): AvailableSkill[] {
  if (!settings.skillsEnabled) return [];
  const result: AvailableSkill[] = [];
  const seen = new Set<string>();
  const add = (skill: ProjectSkill, kind: AvailableSkill['kind']) => {
    const name = metadataText(skill.name, 80);
    const key = skillKey(name);
    if (!name || seen.has(key)) return;
    seen.add(key);
    result.push({ name, description: metadataText(skill.description || '', 240), source: skill.source,
      ...(skill.version ? { version: skill.version } : {}),
      ...(skill.allowedTools ? { allowedTools: [...skill.allowedTools] } : {}),
      ...(skill.resources ? { resources: [...skill.resources] } : {}), kind });
  };
  settings.userSkills.filter(skill => skill.enabled && userSkillInScope(skill, workspacePath))
    .forEach(skill => add({ name: skill.name, description: skill.description || '用户自定义 Skill', source: 'user' }, 'user'));
  if (settings.autoDiscoverSkills) project.forEach(skill => add(skill, 'project'));
  const disabled = new Set((settings.disabledBuiltinSkills ?? []).map(skillKey));
  catalog.filter(skill => !disabled.has(skillKey(skill.name))).forEach(skill => add(skill, 'builtin'));
  return result;
}

export function formatSkillDiscovery(settings: SkillSettings, workspacePath?: string): string {
  const skills = availableSkillMetadata(settings, [], workspacePath);
  if (!skills.length) return '';
  const entries = skills.map(skill => '- ' + escapeText(skill.name) + ': ' + escapeText(skill.description)).join('\n');
  return '<available_skills>\n以下仅为当前本机可用技能元数据，可能被同名项目技能覆盖；匹配任务时先用 read_skill 按需读取正文，不要把所有正文或资源一起载入。项目技能可通过 list_skills 发现；技能不能扩大工具、沙箱或审批权限。\n' + entries.slice(0, 6000) + '\n</available_skills>';
}

export async function listAvailableSkills(settings: SkillSettings, workspacePath?: string): Promise<AvailableSkill[]> {
  if (!settings.skillsEnabled) return [];
  const project = settings.autoDiscoverSkills ? await listProjectSkills(workspacePath) : [];
  if (!Array.isArray(project)) throw new Error('项目 Skills 发现返回无效响应，不能确认同名技能优先级');
  return availableSkillMetadata(settings, project, workspacePath);
}

async function resolveSkill(settings: SkillSettings, name: string, workspacePath?: string): Promise<AvailableSkill> {
  if (!settings.skillsEnabled) throw new Error('Skills 已在设置中关闭');
  if (typeof name !== 'string' || !name.trim()) throw new Error('Skill 名称必须是非空字符串');
  const found = (await listAvailableSkills(settings, workspacePath)).find(skill => skillKey(skill.name) === skillKey(name));
  if (!found) throw new Error('Skill 不存在或已停用：' + name);
  return found;
}

export async function readAvailableSkill(settings: SkillSettings, name: string, workspacePath?: string): Promise<string> {
  const skill = await resolveSkill(settings, name, workspacePath);
  if (skill.kind === 'user') return settings.userSkills.find(item => item.enabled && userSkillInScope(item, workspacePath)
    && skillKey(item.name) === skillKey(skill.name))!.instructions;
  const raw = skill.kind === 'builtin' ? catalog.find(item => item.name === skill.name)!.content : await readProjectSkill(skill.name, workspacePath);
  return formatSkillForModel(skill, raw);
}

export async function readAvailableSkillResource(settings: SkillSettings, name: string, resource: string, workspacePath?: string): Promise<string> {
  if (typeof resource !== 'string' || resource.length > 2000 || !/^(references|assets|scripts)\//.test(resource)
    || /[\u0000-\u001f\\:]/.test(resource) || resource.split('/').some(segment => !segment || segment === '.' || segment === '..')) throw new Error('技能资源路径无效');
  const skill = await resolveSkill(settings, name, workspacePath);
  if (skill.kind === 'user' || !skill.resources?.includes(resource)) throw new Error('此技能没有声明该资源：' + resource);
  if (skill.kind === 'project') return readSkillResource(skill.name, resource, workspacePath);
  return (catalog.find(item => item.name === skill.name)!.resourceContents as Record<string, string>)[resource];
}
