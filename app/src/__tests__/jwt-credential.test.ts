import assert from 'node:assert/strict';
import { containsPastedCredential } from '../api/pasteConfig/chatGuard';
import { extractPasteConfig } from '../api/pasteConfig/extract';
import { resolvePasteConfig } from '../api/pasteConfig/resolve';

const toBase64Url = (value: string) => btoa(value).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
const payload = toBase64Url(JSON.stringify({ sub: 'fixture-user', exp: 1893456000 }));
const signature = toBase64Url('synthetic-signature');
const invalidUtf8Header = btoa(String.fromCharCode(0xff)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = `${header}.${payload}.${signature}`;
const originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = ((..._args: Parameters<typeof fetch>) => {
  networkCalls++;
  throw new Error('JWT recognition must not make a network request');
}) as typeof fetch;

try {
  const positiveInputs = [
    jwt,
    `配置片段：\n${jwt}\n请勿分享`,
    JSON.stringify({ token: jwt }),
    JSON.stringify({ credentials: { jwt } }),
    JSON.stringify({ access_token: jwt }),
  ];
  for (const input of positiveInputs) {
    const parsed = extractPasteConfig(input);
    assert.deepEqual(parsed.keys, [jwt], input);
    const resolved = resolvePasteConfig(input);
    assert.equal(resolved.status, 'needs-provider');
    assert.equal(resolved.configs.length, 0);
    assert.deepEqual(resolved.candidates.providerHints, []);
    assert.ok(!resolved.message.includes(jwt), 'guidance must not echo the JWT');
    assert.equal(containsPastedCredential(input), true);
  }

  const noneHeader = toBase64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }));
  const paddedNoneHeader = toBase64Url(JSON.stringify({ alg: ' none ', typ: 'JWT' }));
  assert.deepEqual(extractPasteConfig(JSON.stringify({ note: jwt })).keys, [], 'JWT-shaped prose fields are not classified as credentials');
  assert.equal(containsPastedCredential(JSON.stringify({ note: jwt })), false);

  const invalidJwtValues = [
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature.extra',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.@@@',
    `${toBase64Url('not-json')}.${payload}.${signature}`,
    `${invalidUtf8Header}.${payload}.${signature}`,
    `${header}.${toBase64Url('[]')}.${signature}`,
    `${toBase64Url(JSON.stringify({ typ: 'JWT' }))}.${payload}.${signature}`,
    `${noneHeader}.${payload}.${signature}`,
    `${paddedNoneHeader}.${payload}.${signature}`,
    `${header}.${payload}.`,
    'alpha.beta.gamma',
    'v1.2.3',
    'com.example.release',
    'api.example.com',
    `A JWT example: ${jwt}`,
  ];
  for (const value of invalidJwtValues) {
    for (const input of [value, JSON.stringify({ token: value })]) {
      assert.deepEqual(extractPasteConfig(input).keys, [], input);
      assert.equal(containsPastedCredential(input), false, input);
    }
  }
  assert.equal(networkCalls, 0, 'JWT shape recognition is local-only');
  console.log(`PASS JWT credential recognition: ${positiveInputs.length} positive forms, ${invalidJwtValues.length} conservative negatives, zero network`);
} finally {
  globalThis.fetch = originalFetch;
}
