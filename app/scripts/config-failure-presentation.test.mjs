import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(), 'config-failure-')), true);
window.__CODEGHOST_TEST__ = true;
const { presentConfigFailure, ConfigTestFailure, isKnownProviderConsoleUrl, trustedProviderConsoleUrl } = await import('../src/api/configFailurePresentation.ts');
const { UsageBudgetExceeded } = await import('../src/api/usageBudget.ts');

for (const [name, error, kind, action] of [
  ['key 401', 'API_401: unauthorized', 'credentials', 'key'],
  ['key 403', 'API_403: forbidden', 'credentials', 'key'],
  ['catalog key 401', 'CATALOG_HTTP_401: supplier catalog request failed', 'credentials', 'key'],
  ['catalog permission 403', 'CATALOG_HTTP_403: supplier catalog request failed', 'authorization', 'key'],
  ['catalog quota 402', 'CATALOG_HTTP_402: supplier catalog request failed', 'quota', 'key'],
  ['catalog rate 429', 'CATALOG_HTTP_429: supplier catalog request failed', 'rate-limit', 'retry'],
  ['catalog server 503', 'CATALOG_HTTP_503: supplier catalog request failed', 'upstream', 'retry'],
  ['browser bridge unavailable', 'PLATFORM_NOT_TAURI: desktop IPC not available', 'platform', 'none'],
  ['catalog launch failure', 'CATALOG_ACCESS: could not start catalog transport', 'catalog-access', 'none'],
  ['catalog DNS', 'CATALOG_NETWORK: could not resolve supplier host', 'network', 'retry'],
  ['catalog TLS', 'CATALOG_TLS: certificate or handshake failed', 'network', 'retry'],
  ['catalog timeout', 'CATALOG_TIMEOUT: supplier request timed out', 'network', 'retry'],
  ['empty catalog', 'CATALOG_EMPTY: no usable model entries', 'catalog-empty', 'model'],
  ['invalid catalog', 'CATALOG_INVALID: unsupported model directory shape', 'catalog-invalid', 'endpoint'],
  ['balance 402', 'API_402: insufficient balance', 'quota', 'key'],
  ['quota 429', 'API_429: insufficient_quota', 'quota', 'key'],
  ['rate 429', 'API_429: rate limit', 'rate-limit', 'retry'],
  ['model 404', 'API_404: model abc not found', 'model-missing', 'model'],
  ['endpoint 404', 'API_404: Not Found', 'endpoint', 'endpoint'],
  ['tools', 'DEVELOPMENT_PROBE_FAILED: bad nonce', 'tools', 'model'],
  ['network', 'TRANSPORT_NETWORK: fetch failed', 'network', 'retry'],
  ['local deadline', 'FAILOVER_DEADLINE: budget reached', 'deadline', 'retry'],
  ['stream idle', 'STREAM_IDLE_TIMEOUT: no data', 'stream-idle', 'retry'],
  ['TLS', 'TRANSPORT_TLS: certificate expired', 'network', 'retry'],
  ['native string', 'curl: (22) The requested URL returned error: 401', 'credentials', 'key'],
  ['native DNS', 'curl: (6) Could not resolve host: fixture.test', 'network', 'retry'],
  ['unknown', 'body mentions API_401 but is not an HTTP error', 'unknown', 'endpoint'],
  ['non-error', undefined, 'unknown', 'endpoint'],
]) test(name, () => {
  const result = presentConfigFailure(error);
  assert.equal(result.kind, kind); assert.equal(result.action, action);
  assert.ok(result.summary.length <= 25); assert.ok(result.label);
  assert.ok(!result.detail.includes('undefined'));
});

test('provider quota failures use only the matching built-in HTTPS console', () => {
  const error = 'API_402: insufficient balance';
  const known = presentConfigFailure(error, 'test', [], { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/v1/chat/completions' });
  assert.equal(known.kind, 'quota'); assert.equal(known.action, 'console');
  assert.equal(known.label, '打开供应商控制台');
  assert.equal(known.consoleUrl, 'https://platform.deepseek.com/api_keys');
  assert.equal(known.providerId, 'deepseek');

  for (const context of [
    { providerId: 'deepseek', baseUrl: 'https://api.example.test/v1' },
    { providerId: 'oneapi', baseUrl: 'https://relay.example.test/v1' },
    { providerId: 'deepseek', baseUrl: 'https://user:pass@api.deepseek.com/v1' },
    { providerId: 'deepseek', baseUrl: 'http://api.deepseek.com/v1' },
  ]) {
    const fallback = presentConfigFailure(error, 'test', [], context);
    assert.equal(fallback.kind, 'quota'); assert.equal(fallback.action, 'endpoint');
    assert.equal(fallback.label, '检查接口地址'); assert.equal(fallback.consoleUrl, undefined);
  }
  assert.equal(presentConfigFailure(error).action, 'key', '没有可靠供应商上下文时保留旧动作');
  assert.equal(trustedProviderConsoleUrl('deepseek', 'https://api.deepseek.com/v1'), 'https://platform.deepseek.com/api_keys');
  assert.equal(trustedProviderConsoleUrl('oneapi', 'https://relay.example.test/v1'), undefined);
  assert.equal(isKnownProviderConsoleUrl('deepseek', 'https://platform.deepseek.com/api_keys'), true);
  assert.equal(isKnownProviderConsoleUrl('deepseek', 'https://attacker.example/api_keys'), false);
});

test('quota notice renders a fixed external link only when trusted; other failures remain actions', async () => {
  const require = createRequire(import.meta.url);
  const source = fs.readFileSync(new URL('../src/components/ConfigFailureNotice.tsx', import.meta.url), 'utf8');
  const exports = {};
  const compiled = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } }).outputText;
  vm.runInNewContext(compiled, { exports, require: id => {
    if (id.endsWith('.css')) return {};
    if (id === './Tooltip') return { Tooltip: props => props.children };
    if (id === '../api/configFailurePresentation') return { isKnownProviderConsoleUrl };
    return require(id);
  } });
  const render = failure => renderToStaticMarkup(exports.ConfigFailureNotice({ failure, onAction: () => undefined }));
  const official = presentConfigFailure('API_402: insufficient balance', 'test', [], { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' });
  const officialHtml = render(official);
  assert.match(officialHtml, /<a[^>]*href="https:\/\/platform\.deepseek\.com\/api_keys"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.match(officialHtml, /打开供应商控制台/);

  const forgedConsoleHtml = render({ ...official, consoleUrl: 'https://attacker.example/api_keys' });
  assert.match(forgedConsoleHtml, /<button[^>]*>检查连接信息<\/button>/);
  assert.doesNotMatch(forgedConsoleHtml, /<a\b/);

  const relay = presentConfigFailure('API_402: insufficient balance', 'test', [], { providerId: 'oneapi', baseUrl: 'https:\/\/relay\.example\.test\/v1' });
  const relayHtml = render(relay);
  assert.match(relayHtml, /<button[^>]*>检查接口地址<\/button>/);
  assert.doesNotMatch(relayHtml, /<a\b/);

  const rateLimit = render(presentConfigFailure('API_429: rate limit', 'test', [], { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' }));
  assert.match(rateLimit, /<button[^>]*>稍后重试<\/button>/);
  assert.doesNotMatch(rateLimit, /<a\b/);
});

test('local budget stays separate from provider balance', () => {
  const result = presentConfigFailure(new UsageBudgetExceeded('daily', 1, 0.1));
  assert.equal(result.kind, 'budget'); assert.equal(result.action, 'budget');
  assert.doesNotMatch(result.summary, /余额|密钥/);
});
test('incomplete error body cannot establish an account failure', () => {
  const result = presentConfigFailure(Object.assign(new Error('API_401: refused'), { errorResponseIncomplete: true }));
  assert.equal(result.kind, 'unknown');
});
test('catalog 404 means unavailable catalog, not missing configured model', () => {
  assert.equal(presentConfigFailure('curl: (22) The requested URL returned error: 404', 'catalog').kind, 'catalog');
});
test('catalog failure details never include supplier response text', () => {
  const raw = 'CATALOG_HTTP_401: supplier catalog request failed';
  const failure = presentConfigFailure(raw, 'catalog', ['opaque-key']);
  assert.equal(failure.kind, 'credentials');
  assert.equal(failure.detail, raw);
  assert.doesNotMatch(failure.detail, /opaque-key|Bearer|Authorization:/i);
});
test('known credentials and syntax are redacted including raw echoed keys', () => {
  const key = 'opaque-credential-without-standard-prefix';
  const raw = `API_401: rejected ${key} Authorization: Bearer abc-secret https://u:proxy-password@proxy.test/v1`;
  const error = new ConfigTestFailure('credentials', raw, [key]);
  const result = presentConfigFailure(error);
  for (const secret of [key, 'abc-secret', 'proxy-password']) assert.ok(!JSON.stringify(result).includes(secret));
  assert.match(result.detail, /proxy.test\/v1/); assert.ok(raw.includes(key));
  assert.equal(error.cause, undefined);
});
