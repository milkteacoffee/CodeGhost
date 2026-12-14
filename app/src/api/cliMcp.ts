import { getAgentSettings } from './agentSettings';
import { connectMcpServer, callMcpTool, disconnectMcpServer } from './mcp';

/** CLI 与桌面共用配置、连接和调用审计；列举不启动任何外部程序。 */
export async function cliMcp(operation: string, workspace: string, serverId?: string,
  tool?: string, args: Record<string, unknown> = {}, allowWrite = false) {
  const servers = getAgentSettings().mcpServers;
  if (operation === 'list') return { success: true, exitCode: 0,
    servers: servers.map(({ id, name, transport, enabled }) => ({ id, name, transport, enabled })) };
  if (operation !== 'call' || !serverId || !tool) {
    return { success: false, exitCode: 2, error: '用法：mcp list 或 mcp call <服务 ID> <工具> --allow-write' };
  }
  if (!allowWrite) return { success: false, exitCode: 2, error: 'MCP 工具可能修改文件或外部系统，必须显式传入 --allow-write' };
  const server = servers.find(item => item.id === serverId);
  if (!server?.enabled) return { success: false, exitCode: 3, error: 'MCP 服务未配置或未启用' };
  // CLI 不接受配置文件中的明文请求头；与桌面使用相同的系统凭据条目。
  if (server.transport !== 'stdio' && server.headers?.trim()) {
    return { success: false, exitCode: 3, error: '远程 MCP 请求头必须先在桌面端保存到系统凭据库' };
  }
  try {
    const snapshot = await connectMcpServer(server, workspace);
    if (!snapshot.tools.some(item => item.name === tool)) {
      return { success: false, exitCode: 2, error: '该 MCP 服务未提供指定工具' };
    }
    const result = await callMcpTool(serverId, tool, args);
    const success = !(result && typeof result === 'object' && 'isError' in result && result.isError === true);
    return { success, exitCode: success ? 0 : 1, result };
  } catch {
    // 外部服务错误可能携带请求头、环境变量或用户参数，不原样输出。
    return { success: false, exitCode: 1, error: 'MCP 连接或工具调用失败，请检查服务配置和调用审计；未自动重放工具调用' };
  } finally {
    await disconnectMcpServer(serverId).catch(() => undefined);
  }
}
