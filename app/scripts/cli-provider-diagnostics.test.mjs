import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installGlobals } from './headless-run.mjs';
installGlobals(mkdtempSync(join(tmpdir(), 'cli-provider-diagnostics-')), false);
window.__CODEGHOST_TEST__ = true;
let credential = 'opaque-fixture-secret', hasCredential = true, requests = 0, mode = 'success';
const original = window.__TAURI_INTERNALS__.invoke;
const invoke = async (command, args) => command === 'get_api_key' ? credential
  : command === 'list_configured_providers' ? args.providerIds.map(id => ({ id, has_key: hasCredential })) : original(command, args);
window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
const { saveProviderOverride, saveModelRoutingConfig, isProviderConnectionComplete, getEffectiveEndpoint } = await import('../src/api/providerConfig.ts');
const { cliProvider } = await import('../src/api/cliProviders.ts');
saveProviderOverride('deepseek', { enabled: true, models: ['fixture-model'] });
saveProviderOverride('qwen', { enabled: true, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['fixture-model'], protocol: 'openai' });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: {} });
globalThis.fetch = async (url) => {
  requests++; assert.match(String(url), /api\.deepseek\.com/, '不得切换供应商');
  if (mode === 'network') throw new Error('TRANSPORT_TIMEOUT: ' + credential);
  if (mode === 'unknown') throw new Error('private callback ' + credential);
  if (mode !== 'success') return new Response('upstream echoed ' + credential, { status: Number(mode) });
  return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
};
for (const [status, kind, action] of [['401', 'credentials', 'key'], ['402', 'quota', 'key'], ['429', 'rate-limit', 'retry'], ['404', 'endpoint', 'endpoint'], ['503', 'network', 'retry'], ['network', 'network', 'retry']]) {
  test('真实CLI调用分类 ' + status, async () => {
    mode = status; const before = requests; const result = await cliProvider('test', 'deepseek');
    assert.equal(result.exitCode, 4); assert.equal(result.success, false);
    assert.equal(result.failure?.kind, kind); assert.equal(result.failure?.action, action);
    assert.equal(typeof result.error, 'string'); assert.ok(result.error.length <= 30);
    assert.equal(requests - before, 1); assert.equal(result.requests, 1);
    const text = JSON.stringify(result); assert.ok(!text.includes(credential)); assert.ok(!text.includes('upstream echoed')); assert.ok(!text.includes('api.deepseek.com'));
    assert.equal(result.failure?.detail, undefined, 'CLI不返回上游正文或脱敏细节');
  });
}
test('workspace凭据缺少专用地址时零请求且可诊断', async () => {
  credential = 'sk-ws-fixture-only'; const before = requests;
  try {
    const listed = await cliProvider('list');
    assert.equal(listed.providers.find(p => p.id === 'qwen').connectionComplete, false);
    const result = await cliProvider('test', 'qwen');
    assert.equal(result.exitCode, 3); assert.equal(result.failure?.kind, 'workspace-endpoint');
    assert.equal(result.requests, 0); assert.match(result.error, /专属连接地址/);
    assert.equal(requests, before); assert.ok(!JSON.stringify(result).includes(credential));
  }
  finally { credential = 'opaque-fixture-secret'; }
});
test('端点完整性正反控制：显式空间地址、Coding Plan与不安全地址', async () => {
  const before = requests;
  try {
    saveProviderOverride('qwen', { baseUrl: 'https://workspace.example/compatible-mode/v1' });
    assert.equal(isProviderConnectionComplete('qwen', true, 'sk-ws-fixture'), true);
    assert.equal(getEffectiveEndpoint('qwen', 'sk-ws-fixture'), 'https://workspace.example/compatible-mode/v1/chat/completions');
    saveProviderOverride('qwen', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' });
    assert.equal(isProviderConnectionComplete('qwen', true, 'sk-sp-fixture'), true);
    assert.equal(getEffectiveEndpoint('qwen', 'sk-sp-fixture'), 'https://coding.dashscope.aliyuncs.com/v1/chat/completions');
    assert.equal(isProviderConnectionComplete('qwen', true, 'sk-ws-fixture'), false);
    saveProviderOverride('deepseek', { baseUrl: 'http://remote.example/v1' });
    assert.equal(isProviderConnectionComplete('deepseek', true, credential), false);
    const listed = await cliProvider('list');
    assert.equal(listed.providers.find(p => p.id === 'deepseek').connectionComplete, false);
    assert.equal(requests, before);
  } finally { saveProviderOverride('deepseek', { baseUrl: '' }); saveProviderOverride('qwen', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }); }
});
test('实际聊天缺少空间地址时保留专属错误与零HTTP请求', async () => {
  const { testProviderConnection } = await import('../src/api/chat.ts');
  const { presentFailure } = await import('../src/api/failurePresentation.ts');
  credential = 'sk-ws-fixture-only'; const before = requests;
  try {
    await assert.rejects(testProviderConnection('qwen', 'fixture-model'), /BAILIAN_WORKSPACE_ENDPOINT_REQUIRED/);
    assert.equal(requests, before);
    const failure = presentFailure('BAILIAN_WORKSPACE_ENDPOINT_REQUIRED');
    assert.equal(failure.action, 'models'); assert.match(failure.summary, /专属连接地址/);
    assert.equal(presentFailure('ENDPOINT_NOT_FOUND').action, 'models');
  } finally { credential = 'opaque-fixture-secret'; }
});
test('传输异常规范分类且不泄露正文', async () => {
  mode = 'unknown'; const result = await cliProvider('test', 'deepseek');
  assert.equal(result.exitCode, 4); assert.equal(result.failure?.kind, 'network');
  assert.ok(!JSON.stringify(result).includes(credential)); assert.ok(!JSON.stringify(result).includes('private callback'));
});
test('成功保持连接探测边界而不声称开发通过', async () => {
  mode = 'success'; const before = requests; const result = await cliProvider('test', 'deepseek');
  assert.equal(result.success, true); assert.equal(result.exitCode, 0); assert.equal(result.failure, undefined);
  assert.equal(requests - before, 1); assert.match(result.note, /不代表项目开发或工具调用已验证/);
});
test('list不发请求且不输出鉴权和地址', async () => {
  const before = requests; const result = await cliProvider('list'); assert.equal(result.success, true); assert.equal(requests, before);
  assert.ok(!JSON.stringify(result).includes(credential)); assert.ok(!JSON.stringify(result).includes('https://'));
});
test('缺凭据与无效操作保留退出码且零请求', async () => {
  const before = requests; hasCredential = false;
  try { assert.equal((await cliProvider('test', 'deepseek')).exitCode, 3); assert.equal((await cliProvider('test', 'missing')).exitCode, 2); assert.equal(requests, before); }
  finally { hasCredential = true; }
});
