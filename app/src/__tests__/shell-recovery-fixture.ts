import { recoveryServer } from './mcp-recovery-fixture';
import type { ToolCall } from '../api/tools';
import { codeModeTrustIdentity } from '../api/mcpCodeMode';
export const shellWorkspace = 'D:/shell-recovery-fixture';
export const shellCall: ToolCall = { name: 'exec_command', arguments: { cmd: 'node', args: ['publish.mjs', 'synthetic_private_value'], cwd: '.' } };
export function shellServer(endpoint = 'synthetic-shell-recovery', call = shellCall) {
  const server = recoveryServer(endpoint);
  server.shellRecovery = [{ id: 'shell-publish', workspace: shellWorkspace, cmd: call.arguments.cmd, args: call.arguments.args, cwd: '.', statusTool: 'deployment_status' }];
  server.shellRecoveryTrustDigest = codeModeTrustIdentity(server);
  return server;
}
export const shellResponse = (proof: { operationId: string; argumentsDigest: string }, state = 'completed') => ({ content: [{ type: 'text', text: JSON.stringify({ operation_id: proof.operationId, arguments_digest: proof.argumentsDigest, state }) }] });
