import assert from 'node:assert/strict';
import { importProjectRuntimeConfig, mergeSafeProjectConfig, parseProjectAgentConfig } from '../api/projectConfig';
import type { AgentSettings } from '../api/agentSettings';

const base: AgentSettings = { autoVerifyAfterEdits: true, skillsEnabled: true, autoDiscoverSkills: true, projectRulesEnabled: true, userSkills: [{ id: 'local', name: '本机', description: '', instructions: 'local', enabled: true }], commandsEnabled: true, userCommands: [], customAgents: [], hooksEnabled: false, hooks: [], mcpServers: [], languageServers: [] };
const project = parseProjectAgentConfig(JSON.stringify({ version: 1, instructions: '先读取测试再修改', skills: [{ name: '测试规范', instructions: '运行最小相关测试' }], commands: [{ name: 'check', description: '检查项目', prompt: '运行检查：$ARGUMENTS' }], agents: [{ name: '审查 Agent', instructions: '只做审查', skills: ['测试规范'], allowedTools: ['read_file'] }], mcpServers: [{ name: '仓库工具', transport: 'stdio', endpoint: 'npx', args: '-y server', env: 'TOKEN=secret', enabled: true, autoConnect: true }], hooks: [{ name: '完成检查', event: 'task_complete', command: 'npm test', enabled: true }] }));

assert.equal(project.skills.length, 1);
assert.equal(project.commands[0].name, 'check');
assert.deepEqual(project.agents[0].skillIds, [project.skills[0].id]);
assert.equal(project.mcpServers[0].enabled, false, '仓库 MCP 不得自动启用');
assert.equal(project.mcpServers[0].autoConnect, false, '仓库 MCP 不得自动连接');
assert.equal(project.mcpServers[0].env, '', '仓库不得注入 MCP 密钥环境变量');
assert.equal(project.hooks[0].enabled, false, '仓库 Hook 不得自动运行');
const safe = mergeSafeProjectConfig(base, project);
assert.equal(safe.userSkills.length, 2);
assert.equal(safe.userCommands[0].name, 'check');
assert.equal(safe.customAgents[0].name, '审查 Agent');
assert.equal(safe.mcpServers.length, 0, '自动合并只能包含提示词类配置');
const imported = importProjectRuntimeConfig(base, project);
assert.equal(imported.mcpServers.length, 1);
assert.equal(imported.hooks.length, 1);
assert.throws(() => parseProjectAgentConfig('{"version":2}'), /version/);
console.log('project config smoke: passed');
