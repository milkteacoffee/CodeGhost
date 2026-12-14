import assert from 'node:assert/strict';
import { containsPastedCredential } from '../api/pasteConfig/chatGuard';

for (const text of [
  'sk-live0123456789abcdef',
  'xqU9mL4vB2cN7pR5tK8wY3zA',
  '{"config":{"token":"xqU9mL4vB2cN7pR5tK8wY3zA"}}',
  String.raw`{"config":{"token":"xqU9mL4vB2cN7pR5tK8wY3z\u0041"}}`,
  '帮我连接 sk-live0123456789abcdef',
  'api_key="credential0123456789"',
  'Authorization: Bearer credential0123456789',
  '{"Authorization":"Bearer credential0123456789"}',
  '{"headers":{"Authorization":"Bearer credential0123456789"}}',
  String.raw`{"headers":{"Authoriz\u0061tion":"\u0042earer credential0123456789"}}`,
  '{"Proxy-Authorization":"Bearer credential0123456789"}',
  '{"headers":{"Proxy-Authorization":"Bearer credential0123456789"}}',
  String.raw`{"headers":{"Proxy-Authoriz\u0061tion":"\u0042earer credential0123456789"}}`,
  '{"Proxy-Authorization":"Bearer credential0123456789"}',
  '{"headers":{"Proxy-Authorization":"Bearer credential0123456789"}}',
  String.raw`{"headers":{"Proxy-Authoriz\u0061tion":"\u0042earer credential0123456789"}}`,
  '{"Authorization":"Bearer token0123456789+/~=="}',
  '{"headers":{"Proxy-Authorization":"Bearer token0123456789+/~=="}}',
  'Authorization: Bearer token0123456789+/~==',
  'Proxy-Authorization: Bearer token0123456789+/~==',
  "curl https://api.example.test -H 'Authorization: Basic dXNlcjpwYXNz'",
  "curl https://api.example.test -u 'test-user:test-pass'",
  'curl https://api.example.test -utest-user:test-pass',
  'curl https://api.example.test -u test-user',
  'curl https://api.example.test --user=test-user:test-pass',
  'curl https://api.example.test --proxy-user=test-user:test-pass',
  'curl https://api.example.test -Utest-user:test-pass',
  'curl https://test-user:test-pass@api.example.test/v1',
  'https://test-user@api.example.test/v1',
  'authorization :\tBaSiC Zm9vOmJhcg==',
  '{"Authorization":"Basic dXNlcjpwYXNz"}',
  String.raw`{"Authoriz\u0061tion":"\u0042asic dXNlcjpwYXNz"}`,
  String.raw`{"url":"https:\/\/fixture-basic-user@relay.example.net\/v1"}`,
  'Authorization: Basic dXNlcjpwYXNz',
  'Proxy-Authorization: Basic dXNlcjpwYXNz',
  '{"apiKey":"credential0123456789","baseURL":"https://relay.invalid/v1"}',
  'x'.repeat(128 * 1024 + 1),
]) assert.equal(containsPastedCredential(text), true);
for (const text of ['', '帮我写一个待办网页', 'https://api.deepseek.com/v1', 'const api_key = process.env.API_KEY;', 'projecttracking2026release', 'src/api/xqU9mL4vB2cN7pR5tK8wY3zA.ts', 'const token = "xqU9mL4vB2cN7pR5tK8wY3zA";', 'xqU9mL4vB2cN7pR5', '550e8400-e29b-41d4-a716-446655440000', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'src/api/keyring.ts', 'curl --user-agent CodeGhost/1.0 https://api.example.test', 'curl --proxy-user-agent CodeGhost/1.0 https://api.example.test', '-u is a curl auth option', 'Authorization: Basic', 'The word Bearer alone is ordinary text', '{"Authorization":"Bearer process.env.API_KEY"}', '{"Proxy-Authorization":"Bearer process.env.API_KEY"}', 'Authorization: Bearer token0123456789=middle', '{"Authorization":"Bearer token0123456789=middle"}', 'Authorization: Bearer process.env.API_KEY', 'Proxy-Authorization: Bearer import.meta.env.API_KEY', 'Authorization: Basic not-base64!', '{"Authorization":"Basic dXNlcg=="}', '{"other":"Basic dXNlcjpwYXNz"}', 'const scheme = "Basic";']) {
  assert.equal(containsPastedCredential(text), false, text);
}
console.log('粘贴密钥守卫：37项拦截、26项普通文本正控制通过。');
