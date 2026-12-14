import assert from 'node:assert/strict';
import { buildPaletteExtensions } from '../api/paletteExtensions';
import type { AgentSettings } from '../api/agentSettings';

const settings: AgentSettings = {
  autoVerifyAfterEdits: true,
  skillsEnabled: true,
  autoDiscoverSkills: true,
  projectRulesEnabled: true,
  commandsEnabled: true,
  hooksEnabled: false,
  hooks: [],
  mcpServers: [],
  languageServers: [],
  userCommands: [{ id: 'command-release', name: 'release', description: '准备发布', prompt: '检查并发布', enabled: true }],
  customAgents: [{ id: 'agent-review', name: '审查 Agent', description: '只做审查', instructions: '审查', providerId: '', model: '', reasoningLevel: 'inherit', allowedTools: [], skillIds: [], mcpServerIds: [], enabled: true }],
  userSkills: [{ id: 'skill-docs', name: '文档整理', description: '整理中文文档', instructions: '整理', enabled: true }],
};

const entries = buildPaletteExtensions(
  settings,
  [
    { name: '文档整理', description: '项目同名技能', source: '.agents/skills/docs/SKILL.md' },
    { name: '安全检查', description: '检查风险', source: '.codeghost/skills/security/SKILL.md' },
  ],
  [
    { server_id: 'docs', server_name: '文档服务', name: 'search', description: '搜索文档', input_schema: {} },
    { server_id: 'docs', server_name: '文档服务', name: 'search', description: '重复项', input_schema: {} },
  ],
);

assert(entries.some(entry => entry.id === 'extension:slash:release' && entry.intent.kind === 'slash'), '用户斜杠命令进入统一面板');
assert(entries.some(entry => entry.id === 'extension:agent:agent-review' && entry.intent.value === 'agent-review'), '启用的自定义 Agent 进入统一面板');
assert.equal(entries.filter(entry => entry.kind === 'skill' && entry.intent.value === '文档整理').length, 1, '同名用户与项目 Skill 去重');
assert(entries.some(entry => entry.kind === 'skill' && entry.intent.value === '安全检查'), '自动发现的项目 Skill 进入统一面板');
assert.equal(entries.filter(entry => entry.kind === 'mcp').length, 1, 'MCP 工具按 Server 和名称去重');
assert(entries.find(entry => entry.kind === 'mcp')?.intent.serverId === 'docs', 'MCP 意图保留 Server 标识但不执行工具');

const disabled = buildPaletteExtensions({ ...settings, commandsEnabled: false, skillsEnabled: false }, [], []);
assert(!disabled.some(entry => entry.kind === 'slash' || entry.kind === 'skill'), '尊重斜杠命令与 Skills 全局开关');

console.log('palette extensions smoke: passed');
