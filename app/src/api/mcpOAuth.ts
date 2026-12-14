import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { mcpFetch } from './mcpTransport';
import type { McpServerConfig } from './agentSettings';
import { getLoginBrowser } from './browserPreference';
import { isTauri } from './keyring';
import { loadMcpOAuthCredential, saveMcpOAuthCredential, type McpOAuthCredential } from './mcpSecrets';
import { redactCredentialText } from './credentialRedaction';

interface ProtectedResourceMetadata { resource?: string; authorization_servers?: string[]; scopes_supported?: string[] }
interface AuthorizationServerMetadata { issuer?: string; authorization_endpoint?: string; token_endpoint?: string; registration_endpoint?: string; code_challenge_methods_supported?: string[] }
interface OAuthDiscovery { resource: string; scopes: string[]; authorizationEndpoint: string; tokenEndpoint: string; registrationEndpoint?: string }
interface CallbackListener { sessionId: string; redirectUri: string }
interface CallbackPayload { sessionId: string; code?: string; state?: string; error?: string }

const request = mcpFetch;

function requireHttps(value: string, label: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:') throw new Error(`${label} 必须使用 HTTPS`);
  url.hash = '';
  return url.toString();
}

function metadataCandidates(issuer: string): string[] {
  const url = new URL(issuer);
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  return [...new Set([
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${url.origin}/.well-known/openid-configuration${path}`,
    `${url.origin}${path}/.well-known/openid-configuration`,
  ])];
}

function resourceMetadataCandidates(endpoint: string): string[] {
  const url = new URL(endpoint);
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  return [...new Set([`${url.origin}/.well-known/oauth-protected-resource${path}`, `${url.origin}/.well-known/oauth-protected-resource`])];
}

async function jsonMetadata<T>(urls: string[]): Promise<T | null> {
  for (const url of urls) {
    try {
      const response = await request(requireHttps(url, 'OAuth 元数据地址'), { headers: { Accept: 'application/json' } });
      if (response.ok) return await response.json() as T;
    } catch { /* 尝试下一个标准发现地址 */ }
  }
  return null;
}

export function parseResourceMetadataHeader(value: string | null): string | null {
  const match = value?.match(/(?:^|,)\s*Bearer\s+[^,]*resource_metadata=(?:"([^"]+)"|([^,\s]+))/i);
  return match?.[1] || match?.[2] || null;
}

export async function discoverMcpOAuth(endpoint: string): Promise<OAuthDiscovery> {
  const resourceUrl = requireHttps(endpoint, '远程 MCP 地址');
  let advertised: string | null = null;
  try {
    const response = await request(resourceUrl, { method: 'GET', headers: { Accept: 'application/json' } });
    advertised = parseResourceMetadataHeader(response.headers.get('www-authenticate'));
  } catch { /* 继续使用 RFC 9728 默认地址 */ }
  const protectedMetadata = await jsonMetadata<ProtectedResourceMetadata>([
    ...(advertised ? [requireHttps(advertised, '受保护资源元数据地址')] : []),
    ...resourceMetadataCandidates(resourceUrl),
  ]);
  const resource = requireHttps(protectedMetadata?.resource || resourceUrl, 'OAuth 资源地址');
  const issuer = protectedMetadata?.authorization_servers?.[0] || new URL(resourceUrl).origin;
  const authorizationMetadata = await jsonMetadata<AuthorizationServerMetadata>(metadataCandidates(requireHttps(issuer, '授权服务器地址')));
  if (!authorizationMetadata?.authorization_endpoint || !authorizationMetadata.token_endpoint) {
    throw new Error('MCP Server 未提供完整 OAuth 授权服务器元数据');
  }
  if (authorizationMetadata.issuer) {
    const expectedIssuer = requireHttps(issuer, '授权服务器地址').replace(/\/$/, '');
    const returnedIssuer = requireHttps(authorizationMetadata.issuer, 'OAuth issuer').replace(/\/$/, '');
    if (expectedIssuer !== returnedIssuer) throw new Error('OAuth 授权服务器 issuer 与发现地址不匹配');
  }
  if (authorizationMetadata.code_challenge_methods_supported && !authorizationMetadata.code_challenge_methods_supported.includes('S256')) {
    throw new Error('MCP OAuth 授权服务器不支持必需的 PKCE S256');
  }
  return {
    resource,
    scopes: protectedMetadata?.scopes_supported || [],
    authorizationEndpoint: requireHttps(authorizationMetadata.authorization_endpoint, 'OAuth 授权地址'),
    tokenEndpoint: requireHttps(authorizationMetadata.token_endpoint, 'OAuth 令牌地址'),
    registrationEndpoint: authorizationMetadata.registration_endpoint ? requireHttps(authorizationMetadata.registration_endpoint, 'OAuth 客户端注册地址') : undefined,
  };
}

function randomUrlSafe(bytes = 32): string {
  const value = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function sanitizeOAuthErrorDescription(description: unknown, fallback: string, sensitiveValues: readonly string[] = []): string {
  if (typeof description !== 'string' || !description.trim()) return fallback;
  const withoutSensitiveValues = [...sensitiveValues].filter(Boolean).sort((left, right) => right.length - left.length)
    .reduce((message, secret) => message.split(secret).join('[REDACTED]'), description.trim());
  return redactCredentialText(withoutSensitiveValues).slice(0, 512);
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function registerClient(endpoint: string, redirectUri: string): Promise<string> {
  const response = await request(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_name: 'CodeGhost', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  });
  const value = await response.json().catch(() => ({})) as { client_id?: string; error_description?: unknown };
  if (!response.ok || !value.client_id) throw new Error(sanitizeOAuthErrorDescription(value.error_description, 'OAuth 动态客户端注册失败'));
  if (value.client_id.length > 2048) throw new Error('OAuth Client ID 超出安全长度限制');
  return value.client_id;
}

async function exchangeToken(endpoint: string, params: URLSearchParams): Promise<{ access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error_description?: unknown }> {
  const response = await request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: params.toString() });
  const value = await response.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error_description?: unknown };
  if (!response.ok || !value.access_token) {
    const sensitiveValues = ['code', 'code_verifier', 'refresh_token', 'client_secret'].map(name => params.get(name) ?? '');
    throw new Error(sanitizeOAuthErrorDescription(value.error_description, 'OAuth 令牌交换失败', sensitiveValues));
  }
  if (value.access_token.length > 65_536 || (value.refresh_token?.length || 0) > 65_536) throw new Error('OAuth 令牌超出安全长度限制');
  return value;
}

async function waitForCallback(sessionId: string): Promise<CallbackPayload> {
  let finish: ((value: CallbackPayload) => void) | undefined;
  const pending = new Promise<CallbackPayload>(resolve => { finish = resolve; });
  const unlisten = await listen<CallbackPayload>('mcp-oauth://callback', event => {
    if (event.payload.sessionId === sessionId) finish?.(event.payload);
  });
  const timer = window.setTimeout(() => finish?.({ sessionId, error: 'OAuth 授权等待超时' }), 305_000);
  try { return await pending; }
  finally { window.clearTimeout(timer); unlisten(); }
}

export async function authorizeMcpOAuth(server: McpServerConfig): Promise<string> {
  if (!isTauri()) throw new Error('MCP OAuth 授权仅在 CodeGhost 桌面版中可用');
  const discovery = await discoverMcpOAuth(server.endpoint);
  const sessionId = randomUrlSafe(24);
  const state = randomUrlSafe(32);
  const verifier = randomUrlSafe(64);
  const challenge = await pkceChallenge(verifier);
  const callback = await invoke<CallbackListener>('start_mcp_oauth_callback', { sessionId });
  const clientId = server.oauthClientId.trim() || (discovery.registrationEndpoint ? await registerClient(discovery.registrationEndpoint, callback.redirectUri) : '');
  if (!clientId) throw new Error('授权服务器不支持动态注册，请填写 OAuth Client ID');
  const scopes = server.oauthScopes.trim() || discovery.scopes.join(' ');
  const authorization = new URL(discovery.authorizationEndpoint);
  authorization.searchParams.set('response_type', 'code');
  authorization.searchParams.set('client_id', clientId);
  authorization.searchParams.set('redirect_uri', callback.redirectUri);
  authorization.searchParams.set('code_challenge', challenge);
  authorization.searchParams.set('code_challenge_method', 'S256');
  authorization.searchParams.set('state', state);
  authorization.searchParams.set('resource', discovery.resource);
  if (scopes) authorization.searchParams.set('scope', scopes);
  const callbackPromise = waitForCallback(sessionId);
  await invoke('open_external_https_url', { browser: getLoginBrowser(), url: authorization.toString() });
  const result = await callbackPromise;
  if (result.error) throw new Error(`OAuth 授权失败：${result.error}`);
  if (!result.code || result.state !== state) throw new Error('OAuth 回调状态校验失败，已拒绝令牌交换');
  const token = await exchangeToken(discovery.tokenEndpoint, new URLSearchParams({ grant_type: 'authorization_code', code: result.code, redirect_uri: callback.redirectUri, client_id: clientId, code_verifier: verifier, resource: discovery.resource }));
  await saveMcpOAuthCredential(server.id, {
    accessToken: token.access_token!, refreshToken: token.refresh_token,
    expiresAt: token.expires_in ? Date.now() + Math.max(0, token.expires_in - 30) * 1000 : undefined,
    tokenEndpoint: discovery.tokenEndpoint, clientId, scope: token.scope || scopes, resource: discovery.resource,
  });
  return clientId;
}

export async function validMcpOAuthCredential(serverId: string): Promise<McpOAuthCredential | null> {
  const credential = await loadMcpOAuthCredential(serverId);
  if (!credential) return null;
  if (!credential.expiresAt || credential.expiresAt > Date.now()) return credential;
  if (!credential.refreshToken) return null;
  const token = await exchangeToken(credential.tokenEndpoint, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: credential.refreshToken, client_id: credential.clientId, resource: credential.resource }));
  const refreshed = { ...credential, accessToken: token.access_token!, refreshToken: token.refresh_token || credential.refreshToken, expiresAt: token.expires_in ? Date.now() + Math.max(0, token.expires_in - 30) * 1000 : undefined, scope: token.scope || credential.scope };
  await saveMcpOAuthCredential(serverId, refreshed);
  return refreshed;
}
