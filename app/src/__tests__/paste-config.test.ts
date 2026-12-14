import assert from 'node:assert/strict';
import { PROVIDERS } from '../data/providers';
import { extractPasteConfig } from '../api/pasteConfig/extract';
import { resolvePasteConfig, type PasteResolution } from '../api/pasteConfig/resolve';
import { maskCredential, resolveKnownKeyPrefix } from '../api/pasteConfig/keyPatterns';

const key = 'sk-fixture0123456789abcdefgh';
const secondKey = 'sk-other0123456789abcdefgh';
const unknownToken = 'xqU9mL4vB2cN7pR5tK8wY3zA';
const base = 'https://relay.example.net/v1';
let cases = 0;
let networkCalls = 0;
const previousFetch = globalThis.fetch;
globalThis.fetch = (() => { networkCalls++; throw new Error('Parsing must not request network'); }) as typeof fetch;

function check(label: string, input: string, status: PasteResolution['status'], expected: Record<string, unknown> = {}) {
  const result = resolvePasteConfig(input);
  assert.equal(result.status, status, label);
  if (status === 'ready') {
    assert.equal(result.configs.length, 1, label);
    for (const [field, value] of Object.entries(expected)) assert.deepEqual(result.configs[0][field as keyof typeof result.configs[0]], value, `${label}: ${field}`);
  } else assert.equal(result.configs.length, 0, `${label}: ambiguous or incomplete inputs must not be connectable`);
  assert.ok(!result.message.includes(key) && !result.message.includes(secondKey), `${label}: message does not expose secrets`);
  for (const config of result.configs) assert.ok(!JSON.stringify(config.evidence).includes(config.apiKey), `${label}: evidence excludes secrets`);
  cases++;
  return result;
}

try {
  // Every configured provider kind uses exact endpoint hosts, not a hardcoded subset.
  for (const provider of PROVIDERS.filter(p => p.base)) {
    check(`JSON provider ${provider.id}`, JSON.stringify({ apiKey: key, baseURL: provider.base, model: 'fixture-coder' }), 'ready', {
      providerId: provider.id, baseUrl: provider.base, apiKey: key, confidence: 'certain', modelHint: 'fixture-coder',
      protocol: provider.protocol === 'anthropic' ? 'anthropic' : 'openai', protocolConfirmed: true,
    });
  }
  const bareUnknown = check('bare unknown key', key, 'needs-provider');
  assert.deepEqual(bareUnknown.candidates.keys, [key]);
  const standaloneUnknown = check('standalone unknown token', unknownToken, 'needs-provider');
  assert.deepEqual(standaloneUnknown.candidates.keys, [unknownToken]);
  assert.ok(!standaloneUnknown.message.includes(unknownToken), 'unknown token is not echoed in guidance');
  for (const [label, input] of [
    ['top-level JSON string', JSON.stringify(unknownToken)],
    ['nested JSON string value', JSON.stringify({ config: { token: unknownToken } })],
    ['escaped JSON string value', String.raw`{"config":{"token":"xqU9mL4vB2cN7pR5tK8wY3z\u0041"}}`],
  ]) {
    const parsed = check(label, input, 'needs-provider');
    assert.deepEqual(parsed.candidates.keys, [unknownToken], `${label}: decoded candidate`);
    assert.ok(!parsed.message.includes(unknownToken), `${label}: unknown token is not echoed`);
  }
  check('unknown token on its own line', `请确认厂商后再连接。\n${unknownToken}\n暂不发起请求。`, 'needs-provider');
  check('supported Coding Plan prefix', 'sk-sp-fixture0123456789', 'ready', { providerId: 'qwen', baseUrl: 'https://coding.dashscope.aliyuncs.com/v1', protocol: 'openai' });
  check('workspace key requires address', 'sk-ws-fixture0123456789', 'needs-address');
  for (const prefix of ['sk-ant-', 'sk-or-', 'sk-proj-', 'sk-svcacct-', 'AIza', 'hf_']) {
    check(`unverified prefix ${prefix}`, prefix + 'fixture0123456789abcdefgh', 'needs-provider');
  }
  check('shell env', `export OPENAI_API_KEY="${key}"\nexport OPENAI_BASE_URL="${base}"`, 'ready', { baseUrl: base, apiKey: key, providerId: 'oneapi' });
  check('unquoted env', `OPENAI_API_KEY=${key}\nOPENAI_BASE_URL=${base}`, 'ready', { baseUrl: base, apiKey: key });
  check('PowerShell env', `$env:OPENAI_API_KEY = '${key}'; $env:OPENAI_BASE_URL = '${base}'`, 'ready', { baseUrl: base, apiKey: key });
  check('Claude Code env', `ANTHROPIC_AUTH_TOKEN=${key}\nANTHROPIC_BASE_URL=${base}\nANTHROPIC_MODEL=claude-fixture`, 'ready', { protocol: 'anthropic', protocolConfirmed: true, modelHint: 'claude-fixture' });
  check('DeepSeek env', `DEEPSEEK_API_KEY=${key}\nDEEPSEEK_BASE_URL=https://api.deepseek.com\nDEEPSEEK_MODEL=deepseek-chat`, 'ready', { providerId: 'deepseek', modelHint: 'deepseek-chat' });
  const bearerToken = 'credential0123456789';
  for (const [label, input] of [
    ['JSON Authorization Bearer', JSON.stringify({ Authorization: `Bearer ${bearerToken}` })],
    ['nested JSON Authorization Bearer', JSON.stringify({ headers: { Authorization: `Bearer ${bearerToken}` } })],
    ['escaped JSON Authorization Bearer', String.raw`{"headers":{"Authoriz\u0061tion":"\u0042earer credential0123456789"}}`],
  ]) {
    const parsed = check(label, input, 'needs-provider');
    assert.deepEqual(parsed.candidates.keys, [bearerToken], `${label}: full token is extracted`);
    assert.ok(!parsed.message.includes(bearerToken), `${label}: guidance does not echo token`);
  }
  check('JSON Authorization env reference is not a key', JSON.stringify({ Authorization: 'Bearer process.env.API_KEY' }), 'needs-key');
  const paddedBearerToken = 'token0123456789+/~==';
  for (const [label, input] of [
    ['JSON Authorization RFC Bearer token', JSON.stringify({ Authorization: `Bearer ${paddedBearerToken}` })],
    ['nested JSON Proxy-Authorization RFC Bearer token', JSON.stringify({ headers: { 'Proxy-Authorization': `Bearer ${paddedBearerToken}` } })],
    ['escaped JSON Authorization RFC Bearer token', String.raw`{"headers":{"Authoriz\u0061tion":"\u0042earer token0123456789\u002b\u002f\u007e\u003d\u003d"}}`],
    ['escaped JSON Proxy-Authorization RFC Bearer token', String.raw`{"headers":{"Proxy-Authoriz\u0061tion":"\u0042earer token0123456789\u002b\u002f\u007e\u003d\u003d"}}`],
  ]) {
    const parsed = check(label, input, 'needs-provider');
    assert.deepEqual(parsed.candidates.keys, [paddedBearerToken], `${label}: full padded token is extracted`);
    assert.ok(!parsed.message.includes(paddedBearerToken), `${label}: guidance does not echo token`);
  }
  check('JSON Bearer internal padding is invalid', JSON.stringify({ Authorization: 'Bearer token0123456789=middle' }), 'needs-key');
  check('JSON API key keeps generic alphabet', JSON.stringify({ apiKey: 'token0123456789+suffix' }), 'needs-key');
  for (const [label, input] of [
    ['JSON Proxy-Authorization Bearer', JSON.stringify({ 'Proxy-Authorization': `Bearer ${bearerToken}` })],
    ['nested JSON Proxy-Authorization Bearer', JSON.stringify({ headers: { 'Proxy-Authorization': `Bearer ${bearerToken}` } })],
    ['escaped JSON Proxy-Authorization Bearer', String.raw`{"headers":{"Proxy-Authoriz\u0061tion":"\u0042earer credential0123456789"}}`],
  ]) {
    const parsed = check(label, input, 'needs-provider');
    assert.deepEqual(parsed.candidates.keys, [bearerToken], `${label}: full token is extracted`);
    assert.ok(!parsed.message.includes(bearerToken), `${label}: guidance does not echo token`);
  }
  for (const [label, input] of [
    ['JSON Proxy-Authorization Bearer', JSON.stringify({ 'Proxy-Authorization': `Bearer ${bearerToken}` })],
    ['nested JSON Proxy-Authorization Bearer', JSON.stringify({ headers: { 'Proxy-Authorization': `Bearer ${bearerToken}` } })],
    ['escaped JSON Proxy-Authorization Bearer', String.raw`{"headers":{"Proxy-Authoriz\u0061tion":"\u0042earer credential0123456789"}}`],
  ]) {
    const parsed = check(label, input, 'needs-provider');
    assert.deepEqual(parsed.candidates.keys, [bearerToken], `${label}: full token is extracted`);
    assert.ok(!parsed.message.includes(bearerToken), `${label}: guidance does not echo token`);
  }
  check('DeepSeek model alone is only a hint', 'DEEPSEEK_MODEL=deepseek-chat', 'needs-key');
  check('conflicting DeepSeek model hints', `DEEPSEEK_MODEL=deepseek-chat\nMODEL=deepseek-reasoner`, 'needs-choice');
  check('Codex mixed TOML auth JSON', `model = "fixture-codex"\nbase_url = "${base}"\nwire_api = "responses"\n{"OPENAI_API_KEY":"${key}"}`, 'ready', { protocol: 'responses', modelHint: 'fixture-codex' });
  check('curl openai', `curl ${base}/chat/completions -H "Authorization: Bearer ${key}" -d '{"model":"fixture-chat"}'`, 'ready', { baseUrl: base, protocol: 'openai', modelHint: 'fixture-chat' });
  check('curl anthropic', `curl ${base}/messages -H 'x-api-key: ${key}' -d '{"model":"fixture-claude"}'`, 'ready', { baseUrl: 'https://relay.example.net', protocol: 'anthropic' });
  check('curl responses', `curl ${base}/responses -H 'Authorization: Bearer ${key}' -d '{"model":"fixture-codex"}'`, 'ready', { baseUrl: base, protocol: 'responses' });
  for (const input of [
    "curl https://relay.example.net/v1 -H 'Authorization: Basic dXNlcjpwYXNz'",
    "curl https://relay.example.net/v1 -u 'fixture-basic-user:fixture-basic-pass'",
    'curl https://relay.example.net/v1 -ufixture-basic-user:fixture-basic-pass',
    'curl https://relay.example.net/v1 --user=fixture-basic-user:fixture-basic-pass',
    'curl https://relay.example.net/v1 --user fixture-basic-user',
    'curl https://relay.example.net/v1 --proxy-user fixture-basic-user:fixture-basic-pass',
    'curl https://relay.example.net/v1 -Ufixture-basic-user:fixture-basic-pass',
    'curl https://fixture-basic-user:fixture-basic-pass@relay.example.net/v1',
    'https://fixture-basic-user@relay.example.net/v1',
    'Proxy-Authorization: Basic dXNlcjpwYXNz',
    '{"Authorization":"Basic dXNlcjpwYXNz"}',
    String.raw`{"Authoriz\u0061tion":"\u0042asic dXNlcjpwYXNz"}`,
    String.raw`{"url":"https:\/\/fixture-basic-user@relay.example.net\/v1"}`,
  ]) {
    const result = check('Basic auth is unsupported', input, 'invalid');
    assert.match(result.message, /不支持 Basic 账号密码认证/);
    assert.ok(!result.message.includes('dXNlcjpwYXNz'));
    assert.ok(!result.message.includes('fixture-basic-user'));
    assert.ok(!result.message.includes('fixture-basic-pass'));
    assert.equal(result.candidates.keys.length, 0);
  }
  check('Basic auth rejected beside API key', `Authorization: Basic dXNlcjpwYXNz\n${key}`, 'invalid');
  check('invalid Basic Base64 is not classified', 'Authorization: Basic not-base64!', 'needs-key');
  check('Basic scheme without credential is not classified', 'Authorization: Basic', 'needs-key');
  check('Python SDK', `client = OpenAI(api_key="${key}", base_url="${base}")\nmodel="fixture-coder"`, 'ready', { protocol: 'openai', modelHint: 'fixture-coder' });
  check('JS SDK', `const client = new OpenAI({apiKey: '${key}', baseURL: '${base}'});`, 'ready', { protocol: 'openai', apiKey: key });
  check('Anthropic SDK', `Anthropic(api_key="${key}", base_url="${base}")`, 'ready', { protocol: 'anthropic' });
  for (const [keyField, urlField] of [['API_KEY', 'BASE_URL'], ['apiKey', 'baseURL'], ['Api_Key', 'Base_Url'], ['api-key', 'base-url']]) {
    check(`JSON field casing ${keyField}`, JSON.stringify({ [keyField]: key, [urlField]: base }), 'ready', { apiKey: key, baseUrl: base });
  }
  check('nested JSON', JSON.stringify({ config: { api_key: key, base_url: base }, model: 'fixture-coder' }), 'ready', { apiKey: key, modelHint: 'fixture-coder' });
  const deepseekConsole = check('console URL only', 'https://platform.deepseek.com/api_keys?source=fixture#secrets', 'needs-key');
  assert.deepEqual(deepseekConsole.keyHelp, { providerId: 'deepseek', providerName: 'DeepSeek 深度求索', url: 'https://platform.deepseek.com/api_keys' });
  const bailianConsole = check('Bailian console URL only', 'https://bailian.console.aliyun.com/?tab=model#/api-key', 'needs-key');
  assert.deepEqual(bailianConsole.keyHelp, { providerId: 'qwen', providerName: '阿里云百炼 · 通义千问', url: 'https://bailian.console.aliyun.com/?tab=model#/api-key' });
  for (const [url, status] of [
    ['http://platform.deepseek.com/api_keys', 'needs-key'],
    ['https://platform.deepseek.com:8443/api_keys', 'needs-key'],
    ['https://user@platform.deepseek.com/api_keys', 'invalid'],
    ['https://platform.deepseek.com.evil.example/api_keys', 'needs-key'],
    ['https://platform.deepseek.com/not-api-keys', 'needs-key'],
  ] as const) assert.equal(check(`untrusted console ${url}`, url, status).keyHelp, undefined);
  const ambiguousConsoles = check('multiple official console URLs', 'https://platform.deepseek.com/api_keys https://platform.openai.com/api-keys', 'needs-key');
  assert.equal(ambiguousConsoles.keyHelp, undefined);
  assert.equal(check('console with API address', `https://platform.deepseek.com/api_keys ${base}`, 'needs-key').keyHelp, undefined);
  assert.equal(check('console with key', `https://platform.deepseek.com/api_keys ${key}`, 'needs-provider').keyHelp, undefined);
  assert.equal(check('API address only', 'https://api.deepseek.com/v1', 'needs-key').keyHelp, undefined);
  check('console URL with unknown key', `https://platform.deepseek.com/api_keys\n${key}`, 'needs-provider');
  check('console plus API URL', `https://platform.openai.com/api-keys\n${base}\n${key}`, 'ready', { providerId: 'oneapi', baseUrl: base });
  check('long prose includes key', `复制以下配置后连接：\n${key}\n地址：${base}\n完成后开始使用。`, 'ready', { apiKey: key, baseUrl: base });
  check('same key repeated', `${key}\nOPENAI_API_KEY="${key}"\n${base}`, 'ready', { apiKey: key });
  check('multiple keys', `${key}\n${secondKey}\n${base}`, 'needs-choice');
  check('multiple hosts', `${key}\n${base}\nhttps://other.example.net/v1`, 'needs-choice');
  check('same host different path', `${key}\n${base}\nhttps://relay.example.net/tenant/v1`, 'needs-choice');
  check('same endpoint repeated', `${key}\n${base}\n${base}/chat/completions`, 'ready', { baseUrl: base, protocol: 'openai' });
  check('mixed endpoint protocols', `${key}\n${base}/chat/completions\n${base}/responses`, 'needs-choice');
  check('multiple model hints', JSON.stringify({ apiKey: key, baseURL: base, model: 'fixture-a', other: { model: 'fixture-b' } }), 'needs-choice');
  check('conflicting protocol fields', `api_key="${key}"\nbase_url="${base}"\nprotocol="anthropic"\nwire_api="responses"`, 'needs-choice');
  check('endpoint overrides SDK hint', `OpenAI(api_key="${key}", base_url="${base}/messages")`, 'ready', { protocol: 'anthropic', baseUrl: 'https://relay.example.net' });
  check('address overrides provider variable', `ANTHROPIC_AUTH_TOKEN=${key}\nOPENAI_BASE_URL=https://api.deepseek.com`, 'ready', { providerId: 'deepseek', protocol: 'openai' });
  check('relay protocol remains unconfirmed', `${key}\n${base}`, 'ready', { protocolConfirmed: false, confidence: 'unknown' });
  for (const url of ['http://remote.example.net/v1', 'https://user:pass@relay.example.net/v1', `${base}?api_key=secret`, `${base}#fragment`, 'file:///tmp/model', 'ftp://relay.example.net/v1']) {
    check(`unsafe address ${url.split(':')[0]}`, JSON.stringify({ apiKey: key, baseURL: url }), 'invalid');
  }
  for (const url of ['http://localhost:1234/v1', 'http://127.0.0.1:1234/v1', 'http://[::1]:1234/v1']) {
    check('local gateway', JSON.stringify({ apiKey: key, baseURL: url }), 'ready', { baseUrl: url, providerId: 'oneapi' });
  }
  for (const host of ['api.openai.com.evil.example', 'api-openai.com', 'api.anthropic.com.evil.example', 'api.deepseek.com.evil.example']) {
    check(`lookalike ${host}`, `${key}\nhttps://${host}/v1`, 'ready', { providerId: 'oneapi', providerName: '第三方中转站', isRelay: true });
  }
  for (const input of ['', 'hello world', 'sk-short', 'sk-xxxxxxxxxxxxxxxx', 'sk-your_key_here', 'API_KEY=undefined', 'api_key="your-api-key"', 'https://api.openai.com/v1', 'API_KEY="placeholder-long-key"',
    'projecttracking2026release', 'src/api/xqU9mL4vB2cN7pR5tK8wY3zA.ts', 'const token = "xqU9mL4vB2cN7pR5tK8wY3zA";', 'xqU9mL4vB2cN7pR5',
    '550e8400-e29b-41d4-a716-446655440000', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef']) {
    check('absent or placeholder key', input, 'needs-key');
  }
  check('non-prefixed header key', `curl ${base} -H 'x-api-key: token0123456789abcdef'`, 'ready', { apiKey: 'token0123456789abcdef' });
  check('oversize input', 'x'.repeat(128 * 1024 + 1), 'invalid');
  check('too many candidates', Array.from({ length: 33 }, (_, i) => `sk-credential0123456789${i}`).join('\n'), 'invalid');
  check('newlines and quotes in secret rejected', JSON.stringify({ apiKey: 'bad\nvalue0123456789', baseURL: base }), 'needs-key');
  check('Coding Plan conflicting hint', `ANTHROPIC_API_KEY=sk-sp-fixture0123456789`, 'needs-provider');
  check('escaped JSON key and URL', String.raw`{"apiKey":"sk-fixture0123456789abc\u0064efgh","baseURL":"https:\/\/relay.example.net\/v1"}`, 'ready', { apiKey: key, baseUrl: base });
  const specialBearer = check('header special characters must not truncate', `curl ${base} -H "Authorization: Bearer token0123456789abcdef+suffix="`, 'ready');
  assert.deepEqual(specialBearer.candidates.keys, ['token0123456789abcdef+suffix=']);
  const proxyBearer = check('Proxy-Authorization header token', `Proxy-Authorization: Bearer ${paddedBearerToken}`, 'needs-provider');
  assert.deepEqual(proxyBearer.candidates.keys, [paddedBearerToken]);
  check('Bearer header env reference is not a key', 'Authorization: Bearer process.env.API_KEY', 'needs-key');
  check('masked key must not truncate', `api_key="sk-fixture0123456789****abcd"\nbase_url="${base}"`, 'needs-key');
  check('ellipsis key must not truncate', `api_key="sk-fixture0123456789…abcd"\nbase_url="${base}"`, 'needs-key');
  check('same host console must not become API', `${key}\nhttps://openrouter.ai/settings/keys`, 'needs-provider');
  check('same host console plus API', `${key}\nhttps://openrouter.ai/settings/keys\nhttps://openrouter.ai/api/v1`, 'ready', { baseUrl: 'https://openrouter.ai/api/v1', providerId: 'openrouter' });
  check('provider custom path does not confirm protocol', `${key}\nhttps://api.minimax.chat/anthropic`, 'ready', { protocolConfirmed: false });
  assert.deepEqual(extractPasteConfig(`curl ${base} -H "X-Malicious: injected" -H "anthropic-version: 2023-06-01"`).keys, []);
  assert.equal(resolveKnownKeyPrefix('sk-ant-fixture0123456789'), undefined);
  assert.equal(maskCredential(key), 'sk-fix…efgh');
  assert.ok(!maskCredential(key).includes(key));
  assert.equal(networkCalls, 0, 'all local recognition is zero-network');
  assert.ok(cases >= 60, 'sample count');
  console.log(`PASS paste config: ${cases} samples; every configured provider, eight input forms, ambiguity, exact hosts, safe addresses, zero network`);
} finally { globalThis.fetch = previousFetch; }
