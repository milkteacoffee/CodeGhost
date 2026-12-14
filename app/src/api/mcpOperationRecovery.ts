import { getAgentSettings, type McpServerConfig } from './agentSettings';
import { callMcpTool, type McpToolInfo } from './mcp';
import { codeModeTrustIdentity, trustedCodeModeTool } from './mcpCodeMode';
import { getStopUnconfirmed } from './executionFailure';
import { mcpFailureIdentity } from './toolRecovery';
import { parseMcpRecoveryRules, mcpRecoveryRuleDigest, operationArgumentsDigest, validMcpOperationProof, type McpOperationProof } from './externalOperationProof';
import type { ToolCall } from './tools';

/** 仅显式用户配置启用；服务端annotations、模型输出和项目提示均不能注册核对器。 */
export function prepareMcpOperation(call: ToolCall, servers: readonly McpServerConfig[] = getAgentSettings().mcpServers): {
  call: ToolCall; proof: McpOperationProof;
} | undefined {
  if (call.name !== 'mcp_call_tool') return;
  const server = servers.find(item => item.id === call.arguments.server_id);
  if (server?.operationRecovery === undefined) return;
  const rules = parseMcpRecoveryRules(server.operationRecovery);
  const rule = rules.find(item => item.writeTool === call.arguments.tool_name);
  if (!rule) return;
  const connectionDigest = codeModeTrustIdentity(server);
  if (!server.enabled || server.operationRecoveryTrustDigest !== connectionDigest
    || !trustedCodeModeTool(server, server.id + '/' + rule.statusTool)
    || trustedCodeModeTool(server, server.id + '/' + rule.writeTool)) {
    throw new Error('外部操作恢复信任已失效：请核对连接及只读状态工具后重新保存适配器');
  }
  const args = call.arguments.arguments ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.hasOwn(args, 'operation_id') || Object.hasOwn(args, 'arguments_digest')) {
    throw new Error('operation_id与arguments_digest由宿主生成，调用方不得提供或覆盖');
  }
  const proof: McpOperationProof = { kind: 'mcp-operation-v1', serverId: server.id, ruleId: rule.id, writeTool: rule.writeTool, connectionDigest,
    ruleDigest: mcpRecoveryRuleDigest(rule), operationId: crypto.randomUUID(), argumentsDigest: operationArgumentsDigest(args), failureIdentity: mcpFailureIdentity(call)! };
  return { proof, call: { ...call, arguments: { ...call.arguments, arguments: {
    ...structuredClone(args), operation_id: proof.operationId, arguments_digest: proof.argumentsDigest,
  } } } };
}

/** 权威服务状态必须回显宿主操作ID与原参数摘要；RPC成功或普通文字不构成确认。 */
export async function inspectMcpOperation(proof: McpOperationProof, context: {
  signal?: AbortSignal; allowed: (serverId: string, statusTool: string, args: Record<string, string>) => boolean;
  servers?: readonly McpServerConfig[];
  call?: typeof callMcpTool;
}): Promise<boolean> {
  if (!validMcpOperationProof(proof)) throw new Error('外部操作核对证据无效');
  context.signal?.throwIfAborted();
  const server = (context.servers ?? getAgentSettings().mcpServers).find(item => item.id === proof.serverId);
  if (!server?.enabled || codeModeTrustIdentity(server) !== proof.connectionDigest || server.operationRecoveryTrustDigest !== proof.connectionDigest) return false;
  let rule;
  try { rule = parseMcpRecoveryRules(server.operationRecovery ?? []).find(item => item.id === proof.ruleId); } catch { return false; }
  const args = { operation_id: proof.operationId, arguments_digest: proof.argumentsDigest };
  if (!rule || rule.writeTool !== proof.writeTool || mcpRecoveryRuleDigest(rule) !== proof.ruleDigest || !trustedCodeModeTool(server, server.id + '/' + rule.statusTool)
    || !context.allowed(server.id, rule.statusTool, args)) return false;
  try {
    const value = await (context.call ?? callMcpTool)(server.id, rule.statusTool,
      args, context.signal);
    context.signal?.throwIfAborted();
    if (!value || typeof value !== 'object') return false;
    const result = value as { isError?: unknown; content?: Array<{ type?: unknown; text?: unknown }> };
    if (result.isError === true || !Array.isArray(result.content) || result.content.length !== 1) return false;
    const block = result.content[0];
    if (block.type !== 'text' || typeof block.text !== 'string' || block.text.length > 64000) return false;
    const observed = JSON.parse(block.text);
    return !!observed && observed.operation_id === proof.operationId && observed.arguments_digest === proof.argumentsDigest && observed.state === 'completed';
  } catch (error) {
    if (getStopUnconfirmed(error)) throw error;
    context.signal?.throwIfAborted(); return false;
  }
}

/** 展示给模型的schema不要求填写宿主拥有的随机身份字段；实际RPC仍使用原服务schema。 */
export function recoveryAwareMcpCatalog(tools: McpToolInfo[], servers: readonly McpServerConfig[] = getAgentSettings().mcpServers): McpToolInfo[] {
  return tools.map(tool => {
    const server = servers.find(item => item.id === tool.server_id);
    if (!server?.operationRecovery?.length || server.operationRecoveryTrustDigest !== codeModeTrustIdentity(server)) return tool;
    let rules;
    try { rules = parseMcpRecoveryRules(server.operationRecovery); } catch { return tool; }
    if (!rules.some(rule => rule.writeTool === tool.name && trustedCodeModeTool(server, server.id + '/' + rule.statusTool))) return tool;
    const schema = structuredClone(tool.input_schema);
    if (schema.properties && typeof schema.properties === 'object') {
      const properties = schema.properties as Record<string, unknown>;
      delete properties.operation_id; delete properties.arguments_digest;
    }
    if (Array.isArray(schema.required)) schema.required = schema.required.filter((key: string) => !['operation_id', 'arguments_digest'].includes(key));
    return { ...tool, input_schema: schema, description: '宿主会自动填写operation_id和arguments_digest，请勿自行传入。' + tool.description };
  });
}
