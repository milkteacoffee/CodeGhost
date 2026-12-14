import { pathExists, readFile } from './fs';
import { clampSubagentRounds, HOOK_EVENTS, isHookConfigured, normalizeHookKind, type AgentSettings, type CustomAgentProfile, type McpServerConfig, type AgentHook, type UserCommand, type UserSkill } from './agentSettings';

export const PROJECT_CONFIG_PATH = '.codeghost/config.json';
export interface ProjectAgentConfig {
  version: 1;
  instructions?: string;
  skills: UserSkill[];
  commands: UserCommand[];
  agents: CustomAgentProfile[];
  mcpServers: McpServerConfig[];
  hooks: AgentHook[];
}

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = (value: unknown, max: number) => Array.isArray(value) ? value.slice(0, max) : [];
const idFor = (kind: string, name: string, index: number) => `project:${kind}:${name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 48) || index}`;

export function parseProjectAgentConfig(raw: string): ProjectAgentConfig {
  if (raw.length > 512_000) throw new Error('项目配置超过 512 KB 安全上限');
  const value = JSON.parse(raw) as Record<string, unknown>;
  if (!value || value.version !== 1) throw new Error('项目配置 version 必须为 1');
  const skills = list(value.skills, 40).map((entry, index) => { const item = entry as Record<string, unknown>; const name = text(item?.name, 80); return { id: idFor('skill', name, index), name, description: text(item?.description, 240), instructions: text(item?.instructions, 40_000), enabled: item?.enabled !== false }; }).filter(item => item.name && item.instructions);
  const commands = list(value.commands, 40).map((entry, index) => { const item = entry as Record<string, unknown>; const name = text(item?.name, 60).replace(/^\/+/, '').toLowerCase(); return { id: idFor('command', name, index), name, description: text(item?.description, 240), prompt: text(item?.prompt, 40_000), enabled: item?.enabled !== false }; }).filter(item => /^[a-z0-9_-]+$/.test(item.name) && item.prompt);
  const skillIds = new Map(skills.map(item => [item.name, item.id]));
  // 项目配置来自共享仓库，默认不允许子 Agent 分发：把共享配置变成无人值守写子任务风险过高，
  // 需要用户在设置页显式开启。subagentMaxRounds 走统一钳制。
  const agents = list(value.agents, 20).map((entry, index) => { const item = entry as Record<string, unknown>; const name = text(item?.name, 80); const reasoning = text(item?.reasoningLevel, 10); return { id: idFor('agent', name, index), name, description: text(item?.description, 240), instructions: text(item?.instructions, 40_000), providerId: text(item?.providerId, 80), model: text(item?.model, 160), reasoningLevel: ['低', '中', '高', '超高', '最高', '极限'].includes(reasoning) ? reasoning as CustomAgentProfile['reasoningLevel'] : 'inherit' as const, allowedTools: list(item?.allowedTools, 80).map(value => text(value, 100)).filter(Boolean), skillIds: list(item?.skills, 40).map(value => skillIds.get(text(value, 80))).filter((value): value is string => Boolean(value)), mcpServerIds: [], enabled: item?.enabled !== false, subagentEnabled: false, subagentMaxRounds: clampSubagentRounds(item?.subagentMaxRounds) }; }).filter(item => item.name);
  const mcpServers = list(value.mcpServers, 20).map((entry, index) => { const item = entry as Record<string, unknown>; const name = text(item?.name, 80); const transport = text(item?.transport, 10); return { id: idFor('mcp', name, index), name, transport: (['stdio', 'sse', 'http'].includes(transport) ? transport : 'stdio') as McpServerConfig['transport'], endpoint: text(item?.endpoint, 2_000), args: text(item?.args, 4_000), env: '', headers: '', authMode: 'headers' as const, oauthClientId: '', oauthScopes: '', enabled: false, autoConnect: false }; }).filter(item => item.name && item.endpoint);
  // 项目级 Hook 的 MCP 目标按名称引用同一份配置里的 Server：共享仓库里没有本机 ID。
  // Agent 档位同理，按名称解析成配置内的生成 ID。
  const hooks = list(value.hooks, 30).map((entry, index): AgentHook => { const item = entry as Record<string, unknown>; const name = text(item?.name, 80); const event = text(item?.event, 30); const kind = normalizeHookKind(item?.kind); const mcpServerId = kind === 'mcp_tool' ? (mcpServers.find(server => server.name === text(item?.mcpServer, 80))?.id ?? '') : ''; const agentProfileId = kind === 'agent' ? (agents.find(agent => agent.name === text(item?.agent, 80))?.id ?? '') : ''; return { id: idFor('hook', name, index), name, event: (HOOK_EVENTS.includes(event as AgentHook['event']) ? event : 'task_complete') as AgentHook['event'], kind, command: text(item?.command, 4_000), httpMethod: text(item?.httpMethod, 10).toUpperCase() || 'POST', httpHeaders: text(item?.httpHeaders, 4_000), mcpServerId, mcpToolName: kind === 'mcp_tool' ? text(item?.mcpTool, 160) : '', mcpArguments: text(item?.mcpArguments, 8_000), promptText: kind === 'prompt' ? text(item?.prompt, 20_000) : '', agentProfileId, timeoutSeconds: Math.min(600, Math.max(1, Number(item?.timeoutSeconds) || 30)), failurePolicy: item?.failurePolicy === 'block' ? 'block' as const : 'continue' as const, enabled: false }; }).filter(item => item.name && isHookConfigured(item) && (item.kind !== 'http' || /^https?:\/\//.test(item.command)));
  return { version: 1, instructions: text(value.instructions, 40_000), skills, commands, agents, mcpServers, hooks };
}

export async function loadProjectAgentConfig(workspacePath?: string): Promise<ProjectAgentConfig | null> {
  if (!await pathExists(PROJECT_CONFIG_PATH, workspacePath).catch(() => false)) return null;
  return parseProjectAgentConfig(await readFile(PROJECT_CONFIG_PATH, workspacePath));
}

const mergeById = <T extends { id: string }>(local: T[], shared: T[]) => [...local.filter(item => !item.id.startsWith('project:')), ...shared];

/** 自动应用纯提示词配置；MCP 与 Hook 涉及进程/网络，只能在设置页显式导入。 */
export function mergeSafeProjectConfig(base: AgentSettings, project: ProjectAgentConfig | null): AgentSettings {
  if (!project) return base;
  return { ...base, userSkills: mergeById(base.userSkills, project.skills), userCommands: mergeById(base.userCommands, project.commands), customAgents: mergeById(base.customAgents, project.agents) };
}

export function importProjectRuntimeConfig(base: AgentSettings, project: ProjectAgentConfig): AgentSettings {
  return { ...mergeSafeProjectConfig(base, project), mcpServers: mergeById(base.mcpServers, project.mcpServers), hooks: mergeById(base.hooks, project.hooks) };
}

export function formatProjectConfigInstructions(project: ProjectAgentConfig | null): string {
  return project?.instructions ? `<codeghost_project_config path="${PROJECT_CONFIG_PATH}">\n${project.instructions}\n</codeghost_project_config>` : '';
}
