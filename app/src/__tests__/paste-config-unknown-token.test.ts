import assert from 'node:assert/strict';
import { containsPastedCredential } from '../api/pasteConfig/chatGuard';
import { extractPasteConfig } from '../api/pasteConfig/extract';
import { resolvePasteConfig } from '../api/pasteConfig/resolve';

const token = 'xqU9mL4vB2cN7pR5tK8wY3zA';
const originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = ((..._args: Parameters<typeof fetch>) => {
  networkCalls++;
  throw new Error('pure paste parsing must not make a network request');
}) as typeof fetch;

try {
for (const input of [
  token,
  `说明文字\n${token}\n更多说明`,
  JSON.stringify(token),
  JSON.stringify({ config: { token } }),
  String.raw`{"config":{"token":"xqU9mL4vB2cN7pR5tK8wY3z\u0041"}}`,
]) {
  const parsed = extractPasteConfig(input);
  assert.deepEqual(parsed.keys, [token], input);
  const resolved = resolvePasteConfig(input);
  assert.equal(resolved.status, 'needs-provider');
  assert.equal(resolved.configs.length, 0);
  assert.ok(!resolved.message.includes(token));
  assert.equal(containsPastedCredential(input), true);
}

for (const input of [
  '',
  '帮我写一个待办网页',
  'projecttracking2026release',
  `src/api/${token}.ts`,
  `const token = "${token}";`,
  token.slice(0, 16),
  '550e8400-e29b-41d4-a716-446655440000',
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'your_token_0123456789ABCDE',
  'exampleCredential0123456789ABCDE',
]) {
  assert.deepEqual(extractPasteConfig(input).keys, [], input);
  assert.equal(containsPastedCredential(input), false, input);
}

assert.equal(networkCalls, 0, 'recognition and provider selection are local-only');
console.log('PASS unknown token guard: standalone and decoded JSON candidates, conservative negative controls, zero network');
} finally {
  globalThis.fetch = originalFetch;
}
