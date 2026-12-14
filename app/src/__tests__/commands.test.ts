import { expandSlashCommand, listSlashCommands } from '../api/commands';
import type { AgentSettings } from '../api/agentSettings';

const base: AgentSettings = {
  skillsEnabled: true,
  autoDiscoverSkills: true,
  projectRulesEnabled: true,
  userSkills: [],
  commandsEnabled: true,
  userCommands: [],
  customAgents: [],
  hooksEnabled: false,
  hooks: [],
  mcpServers: [],
  languageServers: [],
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`✓ ${message}`);
}

const builtIn = expandSlashCommand('/fix 修复登录回调', base);
assert(builtIn.command?.name === 'fix', '识别内置斜杠命令');
assert(builtIn.expanded.includes('修复登录回调'), '将命令参数注入内置工作流');

const customSettings: AgentSettings = {
  ...base,
  userCommands: [
    { id: '1', name: '/fix', description: '项目专用修复', prompt: '先复现，再修复：$ARGUMENTS', enabled: true },
    { id: '2', name: 'disabled', description: '', prompt: '不应出现', enabled: false },
  ],
};
const commands = listSlashCommands(customSettings);
assert(commands.filter(command => command.name === 'fix').length === 1, '自定义命令可覆盖同名内置命令');
assert(commands[0].source === 'user', '自定义命令优先展示');
assert(!commands.some(command => command.name === 'disabled'), '停用的自定义命令不会暴露');
assert(expandSlashCommand('/fix 崩溃', customSettings).expanded === '先复现，再修复：崩溃', '执行自定义命令模板');
assert(expandSlashCommand('/missing', base).expanded === '/missing', '未知斜杠输入作为普通内容发送');
assert(expandSlashCommand('普通任务', base).expanded === '普通任务', '普通输入保持不变');
assert(expandSlashCommand('/fix x', { ...base, commandsEnabled: false }).expanded === '/fix x', '全局停用后作为普通内容而非执行命令');
