import { isMcpServerAllowed, isToolAllowed } from '../api/agent';
import { newCustomAgent } from '../api/agentSettings';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`✓ ${message}`);
}

const profile = newCustomAgent();
assert(profile.reasoningLevel === 'inherit' && profile.enabled, '新 Agent 默认沿用会话配置并启用');
assert(isToolAllowed('read_file', []), '空工具列表表示沿用全部工具');
assert(isToolAllowed('read_file', ['read_file', 'search_files']), '白名单内工具可执行');
assert(!isToolAllowed('exec_command', ['read_file', 'search_files']), '白名单外工具被强制拒绝');
assert(isToolAllowed('mcp_search_tools', ['mcp_list_tools', 'mcp_call_tool']), '已允许 MCP 目录和调用的旧配置可渐进搜索工具');
assert(!isToolAllowed('mcp_search_tools', ['mcp_list_tools']), '没有 MCP 工具调用权限时不开放渐进发现');
assert(isMcpServerAllowed('docs', []), '未绑定 MCP 时沿用全部已连接服务');
assert(isMcpServerAllowed('docs', ['docs']) && !isMcpServerAllowed('shell', ['docs']), 'MCP Server 绑定在执行层强制生效');

const chatSource = readFileSync(resolve(process.cwd(), 'src/components/Chat.tsx'), 'utf8');
const settingsSource = readFileSync(resolve(process.cwd(), 'src/components/Modals.tsx'), 'utf8');
assert(chatSource.includes('<custom_agent') && chatSource.includes('allowedTools: selectedAgent?.allowedTools'), '自定义指令和工具白名单接入真实对话执行链');
assert(chatSource.includes('className="sel agent-select"') && chatSource.includes('agentId: agentId || undefined'), '输入框可切换并持久化会话 Agent');
assert(settingsSource.includes('newCustomAgent()') && settingsSource.includes('AGENT_TOOL_DEFINITIONS.map'), '设置页支持创建 Agent 并配置工具白名单');
