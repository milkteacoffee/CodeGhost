import { getAgentSettings, type AgentSettings } from './agentSettings';

export interface SlashCommand {
  name: string;
  description: string;
  prompt: string;
  source: 'built-in' | 'user';
  /** action：由客户端直接执行，不展开成发给模型的提示词。 */
  kind?: 'prompt' | 'action';
}

const BUILT_IN_COMMANDS: SlashCommand[] = [
  { name: 'resume', description: '核对检查点并继续未完成任务', prompt: '继续上次尚未完成的任务。先核对当前工作区与已保存证据；外部操作结果未知时只读核对，禁止重放。\n$ARGUMENTS', source: 'built-in' },
  { name: 'explain', description: '分析并解释当前项目', prompt: '读取当前工作区的结构和关键文件，解释项目用途、技术栈、主要模块、启动方式和重要约束。', source: 'built-in' },
  { name: 'fix', description: '定位并修复问题', prompt: '定位下面问题的根因，实施最小且完整的修复，并运行与风险匹配的验证：\n$ARGUMENTS', source: 'built-in' },
  { name: 'test', description: '补充并运行测试', prompt: '识别与下面目标相关的测试缺口，补充或修复测试，并运行最相关的测试集：\n$ARGUMENTS', source: 'built-in' },
  { name: 'review', description: '审查未提交变更', prompt: '审查当前工作区未提交变更，优先指出会导致错误、回归、安全问题或缺少测试的具体问题；如未发现问题，明确说明剩余风险。\n$ARGUMENTS', source: 'built-in' },
  { name: 'commit', description: '验证并提交当前变更', prompt: '检查当前工作区变更，运行必要验证；只有确认变更一致且验证通过后，才创建一个描述准确的 Git 提交。不要推送。\n$ARGUMENTS', source: 'built-in' },
  { name: 'init', description: '生成项目 Agent 说明', prompt: '分析当前项目，并创建或更新根目录 AGENTS.md：记录项目结构、开发命令、测试方式、代码规范和 Agent 必须遵守的约束。保留已有且仍有效的内容。', source: 'built-in' },
  { name: 'compact', description: '压缩当前会话上下文', prompt: '把较早的对话压缩成一份摘要，保留最近几轮原文。可以附加关注点，例如“重点保留数据库迁移相关的决定”。', source: 'built-in', kind: 'action' },
];

/**
 * 需要执行本地动作而不是发起模型任务的命令。
 * 这些命令展开成文本再发给模型是没有意义的——压缩是客户端对会话本身的操作。
 */
export const ACTION_COMMANDS = new Set(
  BUILT_IN_COMMANDS.filter(command => command.kind === 'action').map(command => command.name),
);

function normalizeName(value: string): string {
  return value.trim().replace(/^\/+/, '').toLowerCase();
}

export function listSlashCommands(settings: AgentSettings = getAgentSettings()): SlashCommand[] {
  if (!settings.commandsEnabled) return [];
  const custom = settings.userCommands
    .filter(command => command.enabled && normalizeName(command.name) && command.prompt.trim())
    .map(command => ({ name: normalizeName(command.name), description: command.description || '用户自定义命令', prompt: command.prompt, source: 'user' as const }));
  const customNames = new Set(custom.map(command => command.name));
  return [...custom, ...BUILT_IN_COMMANDS.filter(command => !customNames.has(command.name))];
}

export function matchingSlashCommands(query: string, commands: SlashCommand[]): SlashCommand[] {
  const needle = query.trim().toLowerCase();
  return commands.filter(command => !needle || command.name.includes(needle) || command.description.toLowerCase().includes(needle)).slice(0, 12);
}

export function expandSlashCommandFromCommands(input: string, commands: SlashCommand[]): { display: string; expanded: string; args: string; command?: SlashCommand; error?: string } {
  const display = input.trim();
  if (!display.startsWith('/')) return { display, expanded: display, args: '' };
  const match = display.match(/^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/);
  if (!match) return { display, expanded: display, args: '' };
  const name = normalizeName(match[1]);
  const args = (match[2] || '').trim();
  const command = commands.find(item => normalizeName(item.name) === name);
  if (!command) return { display, expanded: display, args: '' };
  // 动作命令不展开成提示词：/compact 后跟的是压缩重点，不是给模型的任务。
  if (command.kind === 'action') return { display, expanded: display, args, command };
  const expanded = command.prompt.includes('$ARGUMENTS')
    ? command.prompt.replaceAll('$ARGUMENTS', args || '（未提供额外说明）')
    : `${command.prompt.trim()}${args ? `\n\n补充要求：\n${args}` : ''}`;
  return { display, expanded, args, command };
}

export function expandSlashCommand(input: string, settings: AgentSettings = getAgentSettings()): { display: string; expanded: string; args: string; command?: SlashCommand; error?: string } {
  if (!settings.commandsEnabled && /^\/(?:compact|resume)(?:\s|$)/i.test(input.trim())) {
    return { display: input.trim(), expanded: input.trim(), args: '', error: '斜杠命令已停用，未发起会话整理' };
  }
  return expandSlashCommandFromCommands(input, listSlashCommands(settings));
}

export { BUILT_IN_COMMANDS };
