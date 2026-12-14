import assert from 'node:assert/strict';
import { installPersistentKvFixture } from './persistent-kv-fixture';

Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI__: { core: {
  invoke: async (command: string) => command === 'get_api_key' ? 'synthetic-key' : null,
} } } });
installPersistentKvFixture();
const { streamChatDetailed } = await import('../api/chat');
const config = await import('../api/providerConfig');
const { saveLocaleEnhancementConfig, getLocaleEnhancementConfig } = await import('../api/localeEnhancementStore');
const { auditLocaleEnhancementConfig } = await import('../api/localeEnhancement');
const { flushPersistentKv } = await import('../api/persistentKv');
const locale = { profile: 'standard' as const, autoByProvider: true, stacks: [], glossaryOverrides: { commit: '提交测试覆盖' } };
saveLocaleEnhancementConfig(locale);
await flushPersistentKv();
assert.deepEqual(getLocaleEnhancementConfig(), locale);
config.saveProviderOverride('openai', { enabled: true, protocol: 'openai', models: ['gpt-fixture'] });
config.saveProviderOverride('deepseek', { enabled: true, models: ['deepseek-fixture'] });
config.saveProviderOverride('oneapi', { enabled: true, protocol: 'openai', baseUrl: 'https://relay.example.test/v1', models: ['unknown-model', 'Qwen/fixture'] });
config.saveModelRoutingConfig({ failoverEnabled: true, providerOrder: ['openai', 'deepseek'], modelOrder: {}, strategy: 'standard' });
const requests: Array<{ url: string; body: any }> = [];
let rejectOpenAI = true;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  requests.push({ url, body: JSON.parse(String(init?.body)) });
  if (rejectOpenAI && url.includes('api.openai.com')) return new Response('unavailable', { status: 503 });
  return new Response('data: {"choices":[{"delta":{"content":"const s = \'原样（内容）\';"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const messages = [{ role: 'system' as const, content: '原始系统提示' }, { role: 'user' as const, content: '保留字符串' }];
const before = JSON.stringify(messages);
const systemText = (request: typeof requests[number]) => request.body.messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n');
const fallback = await streamChatDetailed('openai', 'gpt-fixture', messages, () => {}, undefined, [], 'synthetic-key', undefined, undefined, { maxAttempts: 1, localeEnhancement: locale });
assert.equal(fallback.providerId, 'deepseek');
assert.equal(requests.length, 2);
assert.match(systemText(requests[0]), /中文语境增强/);
assert.match(systemText(requests[0]), /提交测试覆盖/);
assert.doesNotMatch(systemText(requests[1]), /中文语境增强/);
assert.equal(JSON.stringify(messages), before, '故障切换不能污染调用方历史');
assert.equal(fallback.text, "const s = '原样（内容）';", '不改写模型输出或代码字符串');
rejectOpenAI = false;
for (const [providerId, model, probe, profile, expected] of [
  ['deepseek', 'deepseek-fixture', false, 'standard', false],
  ['oneapi', 'unknown-model', false, 'standard', true],
  ['oneapi', 'Qwen/fixture', false, 'standard', false],
  ['oneapi', 'unknown-model', true, 'standard', false],
  ['oneapi', 'unknown-model', false, 'off', false],
] as const) {
  requests.length = 0;
  config.resetProviderFailure(providerId);
  await streamChatDetailed(providerId, model, messages, () => {}, undefined, [], 'synthetic-key', undefined, undefined,
    { singleProvider: true, probe, localeEnhancement: { ...locale, profile } });
  assert.equal(requests.length, 1);
  assert.equal(systemText(requests[0]).includes('中文语境增强'), expected, `${providerId}/${model}/${probe}/${profile}`);
  assert.equal(JSON.stringify(messages), before);
}
// Responses 协议开启增强时仍只写 instructions，不重复进入 input。
config.saveProviderOverride('openai', { enabled: true, protocol: 'responses', models: ['gpt-fixture'] });
requests.length = 0;
globalThis.fetch = async (input, init) => {
  requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
  return new Response('data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":10,"output_tokens":1}}}\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
config.resetProviderFailure('openai');
await streamChatDetailed('openai', 'gpt-fixture', messages, () => {}, undefined, [], 'synthetic-key', undefined, undefined,
  { singleProvider: true, localeEnhancement: locale });
assert.match(requests[0].body.instructions, /原始系统提示[\s\S]*中文语境增强/);
assert.equal(requests[0].body.messages, undefined);
assert.equal(requests[0].body.input.length, 1);
assert.equal(JSON.stringify(messages), before);
const audit = auditLocaleEnhancementConfig({ ...locale, glossaryOverrides: JSON.parse('{" commit ":"第一条","commit":"第二条","__proto__":"非法"}') });
assert.equal(audit.config.glossaryOverrides.commit, '第一条');
assert.equal(Object.getPrototypeOf(audit.config.glossaryOverrides), Object.prototype);
assert.equal(audit.droppedOverrides.length, 2);
await flushPersistentKv();
console.log('中文增强请求体：海外到国产切换、国产不注入、中转实际模型、probe排除、关闭、历史不变、输出不改写和配置审计通过（离线HTTP夹具）');
