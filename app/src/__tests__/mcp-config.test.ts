import assert from 'node:assert/strict';
import { parseLines, splitArgs } from '../api/mcp';
import { newMcpServer } from '../api/agentSettings';

for (const [value, separator, secret] of [
  ['Authorization Bearer mcp-header-secret', ':', 'mcp-header-secret'],
  ['Authorization!: Bearer mcp-invalid-name-secret', ':', 'mcp-invalid-name-secret'],
  ['API_KEY mcp-env-secret', '=', 'mcp-env-secret'],
] as const) {
  let message = '';
  try { parseLines(value, separator); }
  catch (error) { message = error instanceof Error ? error.message : ''; }
  assert.ok(message.includes('格式无效'), 'invalid line should retain a useful format error');
  assert.ok(message.includes('1'), 'invalid line error should identify the line number');
  assert.ok(!message.includes(secret) && !message.includes(value), 'invalid line error must not expose configured values');
}
assert.deepEqual(parseLines('Authorization: Bearer valid-test-token', ':'), { Authorization: 'Bearer valid-test-token' });
assert.deepEqual(parseLines('API_KEY=valid-test-value', '='), { API_KEY: 'valid-test-value' });

const args = splitArgs('-y @modelcontextprotocol/server-filesystem "D:\\My Projects" --flag');
if (args.length !== 4 || args[2] !== 'D:\\My Projects') throw new Error(`MCP 参数解析错误：${JSON.stringify(args)}`);

console.log('✓ MCP stdio 参数支持带空格的引号值');
console.log('✓ MCP Server 必须由用户在设置中显式连接');
if (newMcpServer().autoConnect) throw new Error('新 MCP Server 不应未经用户确认自动连接');
console.log('✓ MCP 自动连接默认关闭，需用户明确开启');
