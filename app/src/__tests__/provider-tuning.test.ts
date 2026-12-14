import assert from 'node:assert/strict';
import './ssr-css-loader';
import { mock } from 'node:test';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
Object.assign(globalThis, { React: { createElement, Fragment }, localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
}, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: {
  invoke: createPersistentKvFixture(async command => command === 'get_api_key' ? 'fixture' : null),
} } } });
const config = await import('../api/providerConfig');
const { failoverTuning, FAILOVER_TUNING_FIELDS } = await import('../api/failoverTuning');
const { streamChatDetailed } = await import('../api/chat');
const { persistentStorage, flushPersistentKv } = await import('../api/persistentKv');
const { failureScope, expandFailoverQueue, listFailoverTraces } = await import('../api/providerFailover');
const { getModelCapabilities } = await import('../api/providerCapability');
const { AdvancedFailoverSettings } = await import('../components/AdvancedFailoverSettings');
const { ModelCapabilitySettings } = await import('../components/ModelCapabilitySettings');
const base = { strategy: 'standard' as const, failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: {} };
config.saveProviderOverride('deepseek', { models: ['primary', 'backup'], enabled: true });
config.saveProviderOverride('qwen', { models: ['cross'], enabled: true });
config.saveModelRoutingConfig(base);
for (const [key, field] of Object.entries(FAILOVER_TUNING_FIELDS)) {
  const name = key as keyof ReturnType<typeof failoverTuning>;
  assert.equal(failoverTuning()[name], field.default);
  assert.equal(failoverTuning({ advanced: { [key]: -100 } })[name], field.min);
  assert.equal(failoverTuning({ advanced: { [key]: 9e10 } })[name], field.max);
  assert.equal(failoverTuning({ advanced: { [key]: NaN } })[name], field.default);
}
assert.equal(failoverTuning({ advanced: { initialCooldownMs: 300000, maxCooldownMs: 60000 } }).maxCooldownMs, 300000);
const health = await import('../api/providerHealth');
health.succeedEndpoint('hot-cooldown');
config.saveModelRoutingConfig({ ...base, advanced: { initialCooldownMs: 5000, maxCooldownMs: 60000 } });
const cooled = health.failEndpoint('hot-cooldown', { kind: 'credentials', code: 401 }, undefined, 1000);
assert.equal(cooled.cooldownMs, 5000, '已有closed状态的下一次熔断必须采用刚保存的初始冷却');
assert.equal(cooled.openUntil, 6000);
config.saveModelRoutingConfig({ ...base, advanced: { targetLimit: 12, requestLimit: 2, attemptsPerProvider: 1, accountThrottleSeconds: 5 } });
assert.equal(failoverTuning().requestLimit, 2);
assert.equal(failureScope({ kind: 'rate-limit', code: 429, retryAfter: 6 }), 'provider');
assert.equal(expandFailoverQueue('deepseek', 'primary', config.getModelRoutingConfig(), {
  modelQueue: () => Array.from({ length: 20 }, (_, index) => `model-${index}`),
}).length, 12);
assert.equal(expandFailoverQueue('deepseek', 'primary', { ...config.getModelRoutingConfig(), failoverEnabled: false, advanced: { targetLimit: 20 } }, {
  modelQueue: () => ['backup'],
}).length, 1);
let requests = 0;
const ok = () => new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
globalThis.fetch = async input => { requests += 1; return String(input).includes('deepseek') ? new Response('bad', { status: 503, headers: { 'retry-after': '0' } }) : ok(); };
const run = (maxAttempts?: number) => streamChatDetailed('deepseek', 'primary', [{ role: 'user', content: 'test' }], () => undefined,
  undefined, [], 'fixture', undefined, undefined, { maxAttempts });
assert.equal((await run()).providerId, 'qwen');
assert.equal(requests, 2, '单目标一次尝试立即生效');
config.resetProviderFailure('deepseek');
config.saveModelRoutingConfig({ ...base, advanced: { attemptsPerProvider: 5, requestLimit: 2 } });
requests = 0;
await assert.rejects(run, error => Boolean((error as { failoverBudgetExhausted?: boolean }).failoverBudgetExhausted));
assert.equal(requests, 2);
config.resetProviderFailure('deepseek');
config.saveModelRoutingConfig({ ...base, advanced: { attemptsPerProvider: 5 } });
requests = 0;
await run(1);
assert.equal(requests, 2, '调用方仅可压低尝试次数');
config.saveProviderOverride('deepseek', { catalogCapabilities: { primary: { vision: false, tools: true, contextTokens: 64000 } },
  modelCapabilities: { primary: { vision: true } } });
assert.deepEqual(getModelCapabilities({ providerId: 'deepseek', model: 'primary' }), { vision: true, tools: true, contextTokens: 64000 });
config.saveProviderOverride('deepseek', { catalogCapabilities: { primary: { vision: false, tools: false, contextTokens: 32000 } } });
assert.deepEqual(getModelCapabilities({ providerId: 'deepseek', model: 'primary' }), { vision: true, tools: false, contextTokens: 32000 });
const advancedUi = renderToStaticMarkup(createElement(AdvancedFailoverSettings, { onChange: () => undefined }));
for (const key of Object.keys(FAILOVER_TUNING_FIELDS)) assert.ok(advancedUi.includes(`failover-${key}`));
assert.match(advancedUi, /恢复默认切换参数/);
const capabilityUi = renderToStaticMarkup(createElement(ModelCapabilitySettings, { models: ['primary'], value: {},
  catalog: { primary: { tools: false } }, onChange: () => undefined }));
assert.equal((capabilityUi.match(/role="combobox"/g) ?? []).length, 5, '能力面板保留模型、思考、图片、工具和录音五个真实选择器');
assert.match(capabilityUi, /settings-disclosure-trigger/);
assert.match(capabilityUi, /aria-expanded="false"/);
assert.match(capabilityUi, /模型能做什么/);
assert.match(capabilityUi, /只有明确不支持时，才会排除该模型。/);
assert.match(capabilityUi, /模型和当前连接都确认支持后，才直接发送录音/);
assert.match(capabilityUi, /输入 Token 数设置单次上限；Token 是模型计算文字用量的单位，不等于普通字数。/);
for (const [key, label, selected] of [
  ['model', '编辑模型', 'primary'],
  ['reasoning', '思考档位协议', '自动识别'],
  ['vision', '接收图片', '按默认方式处理'],
  ['tools', '使用工具', '按默认方式处理'],
  ['audioInput', '直接接收录音（MP3/WAV）', '按默认方式处理'],
]) {
  const id = `capability-${key}`;
  assert.ok(capabilityUi.includes(`<label for="${id}">${label}</label>`), `${id} 必须关联真实标签`);
  const combobox = capabilityUi.match(new RegExp(`<button\\b[^>]*\\bid="${id}"[^>]*>(.*?)</button>`));
  assert.ok(combobox, `必须渲染 ${id} 的真实按钮`);
  assert.match(combobox[0], /role="combobox"/);
  assert.match(combobox[0], /aria-expanded="false"/);
  assert.ok(combobox[1].includes(`<span class="bounded-select-value">${selected}</span>`), `${id} 必须显示选中正文 ${selected}`);
}
assert.match(capabilityUi, /<button\b[^>]*\bid="capability-tools"[^>]*>.*?<\/button><div class="hint">模型信息：不支持；只有明确不支持时，才会排除该模型。<\/div>/);
await flushPersistentKv();
config.resetProviderFailure('deepseek');
config.saveModelRoutingConfig({ ...base, advanced: { totalDeadlineMs: 30000 } });
await flushPersistentKv();
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
let requestSignal: AbortSignal | null | undefined;
let entered: () => void = () => undefined;
const started = new Promise<void>(resolve => { entered = resolve; });
globalThis.fetch = async (_url, init) => { requestSignal = init?.signal; entered(); return new Promise<Response>(() => undefined); };
const pending = run();
const rejected = assert.rejects(pending, error => {
  assert.match(String(error), /FAILOVER_DEADLINE/);
  assert.match((error as { failoverTrace: string }).failoverTrace, /整体时限/);
  return true;
});
await started;
mock.timers.tick(30000);
await rejected;
assert.equal(requestSignal?.aborted, true);
assert.equal(config.getProviderHealth('deepseek').consecutiveFailures, 0, '整体时限不是供应商故障');
assert.equal(listFailoverTraces()[0].attempts[0].skipReason, 'deadline');
mock.timers.reset();
await flushPersistentKv();
persistentStorage.removeItem('codeghost.model-routing.v1');
assert.equal(failoverTuning().attemptsPerProvider, 3);
console.log('PASS 整任务D 参数范围/热更新/授权边界/预算/调用覆盖/能力来源/配置界面/整体时限');
