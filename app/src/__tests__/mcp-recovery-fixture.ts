import type { McpServerConfig } from '../api/agentSettings';
import { codeModeTrustIdentity } from '../api/mcpCodeMode';
export function recoveryServer(endpoint = 'synthetic-recovery'): McpServerConfig {
  const server: McpServerConfig = { id: 'recovery-fixture', name: 'Synthetic recovery', transport: 'stdio', endpoint,
    args: '', env: '', headers: '', authMode: 'headers', oauthClientId: '', oauthScopes: '', enabled: true, autoConnect: false,
    codeModeReadOnlyTools: ['deployment_status'], operationRecovery: [{ id: 'publish', writeTool: 'deploy', statusTool: 'deployment_status' }] };
  server.codeModeTrustDigest = server.operationRecoveryTrustDigest = codeModeTrustIdentity(server);
  return server;
}
export const recoveryCall = { name: 'mcp_call_tool', arguments: { server_id: 'recovery-fixture', tool_name: 'deploy',
  arguments: { artifact: 'synthetic.bin', version: 'fixture', password: 'synthetic_private_value' } } };
