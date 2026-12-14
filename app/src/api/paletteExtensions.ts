import type { AgentSettings } from './agentSettings';
import { availableSkillMetadata } from './skillRegistry';
import { listSlashCommands } from './commands';
import type { ProjectSkill } from './instructions';
import type { McpToolInfo } from './mcp';

export type PaletteExtensionKind = 'slash' | 'agent' | 'skill' | 'mcp';

export interface PaletteIntent {
  kind: PaletteExtensionKind;
  value: string;
  label: string;
  serverId?: string;
  serverName?: string;
}

export interface PaletteExtension {
  id: string;
  kind: PaletteExtensionKind;
  label: string;
  description: string;
  keywords: string;
  icon: string;
  intent: PaletteIntent;
}

const clean = (value: string | undefined, max: number) => (value || '').replace(/\s+/g, ' ').trim().slice(0, max);
const key = (value: string) => value.trim().toLocaleLowerCase();

/**
 * 将用户和工作区扩展映射为统一命令面板条目。
 * 这里只生成“选择意图”，绝不直接调用 MCP 或执行仓库提供的命令。
 */
export function buildPaletteExtensions(
  settings: AgentSettings,
  projectSkills: ProjectSkill[] = [],
  mcpTools: McpToolInfo[] = [],
): PaletteExtension[] {
  const slash = listSlashCommands(settings).slice(0, 80).map(command => {
    const name = clean(command.name, 60);
    const description = clean(command.description, 240) || '把命令模板插入当前任务输入框';
    return {
      id: `extension:slash:${name}`,
      kind: 'slash' as const,
      label: `斜杠命令：/${name}`,
      description,
      keywords: `slash command workflow 斜杠 命令 ${name} ${description}`,
      icon: 'i-slash',
      intent: { kind: 'slash' as const, value: name, label: `/${name}` },
    };
  });

  const agents = settings.customAgents.filter(agent => agent.enabled && clean(agent.name, 80)).slice(0, 40).map(agent => {
    const name = clean(agent.name, 80);
    const description = clean(agent.description, 240) || '切换当前会话使用的自定义 Agent';
    return {
      id: `extension:agent:${agent.id}`,
      kind: 'agent' as const,
      label: `Agent：${name}`,
      description,
      keywords: `agent profile 自定义 智能体 ${name} ${description}`,
      icon: 'i-zap',
      intent: { kind: 'agent' as const, value: agent.id, label: name },
    };
  });

  const seenSkills = new Set<string>();
  const skills: PaletteExtension[] = [];
  const addSkill = (nameValue: string, descriptionValue: string, source: string) => {
    const name = clean(nameValue, 80);
    const normalized = key(name);
    if (!name || seenSkills.has(normalized) || skills.length >= 80) return;
    seenSkills.add(normalized);
    const description = clean(descriptionValue, 240) || '在当前任务中明确使用此 Skill';
    skills.push({
      id: `extension:skill:${source}:${normalized}`,
      kind: 'skill',
      label: `Skill：${name}`,
      description,
      keywords: `skill workflow 技能 ${name} ${description}`,
      icon: 'i-bulb',
      intent: { kind: 'skill', value: name, label: name },
    });
  };
  if (settings.skillsEnabled) {
    availableSkillMetadata(settings, projectSkills).forEach(skill => addSkill(skill.name, skill.description, skill.kind));
  }

  const seenTools = new Set<string>();
  const tools: PaletteExtension[] = [];
  for (const tool of mcpTools.slice(0, 160)) {
    const serverId = clean(tool.server_id, 100);
    const toolName = clean(tool.name, 100);
    const unique = `${serverId}\u0000${toolName}`;
    if (!serverId || !toolName || seenTools.has(unique)) continue;
    seenTools.add(unique);
    const serverName = clean(tool.server_name, 80) || serverId;
    const description = clean(tool.description, 240) || '让 Agent 通过正常审批流程使用此 MCP 工具';
    tools.push({
      id: `extension:mcp:${serverId}:${toolName}`,
      kind: 'mcp',
      label: `MCP：${serverName} / ${toolName}`,
      description,
      keywords: `mcp tool 工具 ${serverName} ${toolName} ${description}`,
      icon: 'i-cloud',
      intent: { kind: 'mcp', value: toolName, label: toolName, serverId, serverName },
    });
  }

  return [...slash, ...agents, ...skills, ...tools];
}
