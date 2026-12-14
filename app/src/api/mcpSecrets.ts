import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './keyring';

export async function saveMcpHeaders(serverId: string, headers: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_mcp_headers', { serverId, headers });
}

export async function loadMcpHeaders(serverId: string): Promise<string> {
  if (!isTauri()) return '';
  return (await invoke<string | null>('get_mcp_headers', { serverId })) || '';
}

export async function removeMcpHeaders(serverId: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('delete_mcp_headers', { serverId });
}

export interface McpOAuthCredential {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenEndpoint: string;
  clientId: string;
  scope?: string;
  resource: string;
}

export async function saveMcpOAuthCredential(serverId: string, credential: McpOAuthCredential): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_mcp_oauth_credential', { serverId, credential: JSON.stringify(credential) });
}

export async function loadMcpOAuthCredential(serverId: string): Promise<McpOAuthCredential | null> {
  if (!isTauri()) return null;
  const value = await invoke<string | null>('get_mcp_oauth_credential', { serverId });
  if (!value) return null;
  try { return JSON.parse(value) as McpOAuthCredential; } catch { return null; }
}

export async function removeMcpOAuthCredential(serverId: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('delete_mcp_oauth_credential', { serverId });
}
