import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { discoverMcpOAuth, parseResourceMetadataHeader, sanitizeOAuthErrorDescription, validMcpOAuthCredential } from '../api/mcpOAuth';

assert.equal(parseResourceMetadataHeader('Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"'), 'https://mcp.example.com/.well-known/oauth-protected-resource');
assert.equal(parseResourceMetadataHeader('Basic realm="legacy"'), null);

const originalFetch = globalThis.fetch;
const requested: string[] = [];
globalThis.fetch = async input => {
  const url = String(input); requested.push(url);
  if (url === 'https://mcp.example.com/rpc') return new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Bearer resource_metadata="https://mcp.example.com/oauth-resource"' } });
  if (url === 'https://mcp.example.com/oauth-resource') return Response.json({ resource: 'https://mcp.example.com/rpc', authorization_servers: ['https://auth.example.com'], scopes_supported: ['mcp:tools'] });
  if (url === 'https://auth.example.com/.well-known/oauth-authorization-server') return Response.json({ issuer: 'https://auth.example.com', authorization_endpoint: 'https://auth.example.com/authorize', token_endpoint: 'https://auth.example.com/token', registration_endpoint: 'https://auth.example.com/register', code_challenge_methods_supported: ['S256'] });
  return new Response('', { status: 404 });
};

try {
  const metadata = await discoverMcpOAuth('https://mcp.example.com/rpc');
  assert.equal(metadata.resource, 'https://mcp.example.com/rpc');
  assert.equal(metadata.authorizationEndpoint, 'https://auth.example.com/authorize');
  assert.equal(metadata.tokenEndpoint, 'https://auth.example.com/token');
  assert.deepEqual(metadata.scopes, ['mcp:tools']);
  assert(requested.includes('https://mcp.example.com/oauth-resource'));
} finally { globalThis.fetch = originalFetch; }

const originalWindow = globalThis.window;
const runtime = globalThis as typeof globalThis & { __CODEGHOST_NATIVE_RUNTIME__?: boolean };
const originalNativeRuntime = runtime.__CODEGHOST_NATIVE_RUNTIME__;
const refreshSecret = 'refresh-short-secret';
const codeSecret = 'oauth-code-secret';
const verifierSecret = 'pkce-verifier-secret';
let savedCredential: string | null = null;
const commandCalls: string[] = [];
Object.assign(globalThis, {
  window: { __TAURI_INTERNALS__: { invoke: async (command: string, args?: { credential?: string }) => {
    commandCalls.push(command);
    if (command === 'get_mcp_oauth_credential') return JSON.stringify({
      accessToken: 'old-access', refreshToken: refreshSecret, expiresAt: 1,
      tokenEndpoint: 'https://auth.example.com/token', clientId: 'client', resource: 'https://mcp.example.com/rpc',
    });
    if (command === 'set_mcp_oauth_credential') { savedCredential = args?.credential ?? null; return null; }
    if (command === 'start_mcp_oauth_callback') return { sessionId: 'session', redirectUri: 'http://127.0.0.1/callback' };
    if (command === 'open_external_https_url') return null;
    return null;
  } } },
  __CODEGHOST_NATIVE_RUNTIME__: true,
});
try {
  globalThis.fetch = async (_input, init) => {
    const body = new URLSearchParams(String(init?.body ?? ''));
    if (body.get('grant_type') === 'refresh_token') {
      return Response.json({ error_description: `Refresh failed for ${refreshSecret}` }, { status: 400 });
    }
    if (body.get('grant_type') === 'authorization_code') {
      assert.ok(body.get('code') === codeSecret, 'authorization code is sent to token endpoint');
      assert.ok(Boolean(body.get('code_verifier')), 'PKCE verifier is sent to token endpoint');
      return Response.json({ error_description: `Invalid code ${codeSecret}; verifier ${verifierSecret}` }, { status: 400 });
    }
    return Response.json({ error_description: 'client_secret=registration-secret' }, { status: 400 });
  };

  let refreshMessage = '';
  try { await validMcpOAuthCredential('remote'); }
  catch (error) { refreshMessage = error instanceof Error ? error.message : ''; }
  assert.ok(refreshMessage.includes('Refresh failed'), 'refresh failure remains actionable');
  assert.ok(!refreshMessage.includes(refreshSecret), 'refresh token is removed from surfaced errors');
  assert.ok(commandCalls.includes('get_mcp_oauth_credential'));
  assert.equal(savedCredential, null, 'failed refresh does not overwrite stored credentials');

  const registrationMessage = sanitizeOAuthErrorDescription('OAuth registration failed: client_secret=registration-secret', 'OAuth registration failed');
  assert.ok(!registrationMessage.includes('registration-secret'), 'credential syntax in registration errors is redacted');
  assert.ok(registrationMessage.includes('OAuth'), 'registration errors retain a safe context');

  const exchangeMessage = sanitizeOAuthErrorDescription(
    `Invalid code ${codeSecret}; verifier ${verifierSecret}; refresh ${refreshSecret}`,
    'OAuth token exchange failed',
    [codeSecret, verifierSecret, refreshSecret],
  );
  assert.ok(exchangeMessage.includes('Invalid code'), 'exchange errors retain safe server context');
  assert.ok(!exchangeMessage.includes(codeSecret) && !exchangeMessage.includes(verifierSecret)
    && !exchangeMessage.includes(refreshSecret), 'authorization code, verifier, and refresh token are removed');
  assert.equal(sanitizeOAuthErrorDescription({ unexpected: true }, 'OAuth token exchange failed'), 'OAuth token exchange failed',
    'non-string error descriptions use a fixed fallback');
} finally {
  globalThis.fetch = originalFetch;
  globalThis.window = originalWindow;
  if (originalNativeRuntime === undefined) delete runtime.__CODEGHOST_NATIVE_RUNTIME__;
  else runtime.__CODEGHOST_NATIVE_RUNTIME__ = originalNativeRuntime;
}

const modal = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Modals.tsx'), 'utf8');
const oauth = fs.readFileSync(path.resolve(process.cwd(), 'src/api/mcpOAuth.ts'), 'utf8');
const mcpDetails = fs.readFileSync(path.resolve(process.cwd(), 'src/components/McpServerDetails.tsx'), 'utf8');
assert(mcpDetails.includes('OAuth 2.1') && mcpDetails.includes('浏览器授权') && mcpDetails.includes('清除授权'));
assert(!modal.includes("settingsTab === 'mcp'"), 'OAuth 管理统一在技能仓库');
assert(oauth.includes("code_challenge_method', 'S256'") && oauth.includes("authorization.searchParams.set('resource'"));
assert(oauth.includes('saveMcpOAuthCredential') && oauth.includes('start_mcp_oauth_callback'));
console.log('✓ 远程 MCP OAuth 支持元数据发现、PKCE、本机回调与系统凭据');
