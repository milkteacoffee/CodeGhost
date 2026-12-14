import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelGenerationDraft, mergeModelGenerationEndpoints, resolveGenerationPricing, estimateMediaCost, inferredGenerationShape } from '../api/modelGenerationConfig';
import { knownModelOutputType } from '../api/modelOutputTypes';
import { modelOutputProfile } from '../api/modelOutput';
import { parsePricingDraft, toPricingDraft } from '../api/modelPricing';
import { saveProviderOverride } from '../api/providerConfigStore';
import { appendUsage, parseUsageLedger } from '../api/usageLedger';
import { summarizeUsage } from '../api/usageSummary';
import { exportUsage } from '../api/usageExport';
import type { GenerationEndpoint } from '../api/generation/types';
import { installPersistentKvFixture } from './persistent-kv-fixture';

Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true,
  __TAURI_INTERNALS__: { invoke: async () => null } } });
installPersistentKvFixture();
const endpoint: GenerationEndpoint = { id: 'synthetic-image', providerId: 'oneapi-fixture', label: 'fixture',
  kind: 'image', shape: 'openai-images', baseUrl: 'https://relay.example.test/v1', models: ['gpt-image-1', 'other-image'], enabled: true, verified: false,
  pricing: { amount: 9, currency: 'CNY', unit: 'artifact' } };

test('识别文本、图片、视频和音频，不把图片理解认成生成', () => {
  for (const model of ['gpt-image-1.5', 'google/imagen-4.0-generate-001', 'gemini-2.5-flash-image', 'flux.1-dev']) assert.equal(knownModelOutputType(model), 'image');
  for (const model of ['wan2.6-t2v', 'sora-2', 'veo-3.1']) assert.equal(knownModelOutputType(model), 'video');
  for (const model of ['gpt-4o-mini-tts', 'qwen3-tts-flash']) assert.equal(knownModelOutputType(model), 'audio-speech');
  for (const model of ['gpt-4o', 'gemini-2.5-pro', 'image-understanding-alias', 'unknown']) assert.equal(knownModelOutputType(model), undefined);
  assert.equal(modelOutputProfile('fixture', 'vision-alias', { capabilities: {}, catalog: { 'vision-alias': { vision: true, outputType: 'text' } }, endpoints: [] }).type, 'text');
  assert.equal(modelOutputProfile('fixture', 'custom-video', { capabilities: {}, catalog: { 'custom-video': { outputType: 'video' } }, endpoints: [] }).type, 'video');
  assert.equal(modelOutputProfile('fixture', 'custom-video', { capabilities: { 'custom-video': { outputType: 'audio-sfx' } }, catalog: { 'custom-video': { outputType: 'video' } }, endpoints: [] }).type, 'audio-sfx');
});

test('自动建立当前密钥分组的协议，未知视频不猜映射', () => {
  const image = modelGenerationDraft('oneapi-fixture', 'gpt-image-1', 'image', 'https://relay.example.test/v1', []);
  assert.equal(image.endpoint.shape, 'openai-images');
  assert.equal(image.endpoint.providerId, 'oneapi-fixture');
  assert.equal(image.endpoint.enabled, true);
  assert.equal(modelGenerationDraft('google', 'gemini-2.5-flash-image', 'image', 'https://generativelanguage.googleapis.com/v1beta/openai', []).endpoint.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(modelGenerationDraft('qwen', 'wan2.6-t2v', 'video', 'https://dashscope.aliyuncs.com/compatible-mode/v1', []).endpoint.shape, 'qwen-video');
  assert.equal(modelGenerationDraft('oneapi-fixture', 'video-alias', 'video', 'https://relay.example.test/v1', []).endpoint.enabled, false);
  assert.equal(modelGenerationDraft('oneapi-fixture', 'video-alias', 'video', 'https://relay.example.test/v1', []).endpoint.shape, 'custom');
});

test('共享旧端点按模型拆分，保留其他分组、原地址和其他模型', () => {
  const other = { ...endpoint, id: 'other-group', providerId: 'oneapi-other' };
  const result = mergeModelGenerationEndpoints({ providerId: 'oneapi-fixture', models: ['gpt-image-1'], outputType: () => 'image',
    baseUrl: 'https://relay.example.test/v1', drafts: {}, endpoints: [endpoint, other] });
  assert.equal(result.length, 3);
  assert.deepEqual(result.find(item => item.id === endpoint.id)?.models, ['other-image']);
  assert.equal(result.find(item => item.id === other.id)?.providerId, 'oneapi-other');
  const selected = result.find(item => item.id !== endpoint.id && item.id !== other.id)!;
  assert.deepEqual(selected.models, ['gpt-image-1']);
  assert.equal(selected.providerId, endpoint.providerId);
  assert.equal(selected.enabled, true);
  assert.equal(mergeModelGenerationEndpoints({ providerId: 'oneapi-fixture', models: ['gpt-image-1'], outputType: () => 'text',
    baseUrl: endpoint.baseUrl, drafts: {}, endpoints: [endpoint] })[0].models[0], 'other-image');
});

test('已知协议分支与未知地址明确区分，不把未知音效猜成语音', () => {
  for (const [model, kind, url, expected] of [
    ['image', 'image', 'not-a-url', 'custom'],
    ['image', 'image', 'https://openrouter.ai/api/v1', 'openrouter-image'],
    ['wan2.6-image', 'image', 'https://dashscope-intl.aliyuncs.com', 'qwen-wanx'],
    ['qwen3-tts-flash', 'audio-speech', 'https://dashscope.aliyuncs.com', 'qwen-speech'],
    ['unknown', 'audio-sfx', 'https://dashscope.aliyuncs.com', 'custom'],
    ['imagen-4.0-generate-001', 'image', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-image'],
    ['seedream', 'image', 'https://ark.cn-beijing.volces.com/api/v3', 'volc-visual'],
    ['tts-1-hd', 'audio-speech', 'https://relay.example.test/v1', 'openai-speech'],
    ['voice-alias', 'audio-speech', 'https://relay.example.test/v1', 'custom'],
  ] as const) assert.equal(inferredGenerationShape(model, kind, url), expected);
  assert.equal(modelGenerationDraft('qwen', 'qwen3-tts-flash', 'audio-speech', 'https://dashscope.aliyuncs.com', []).endpoint.shape, 'qwen-speech');
});

test('兼容图像编辑、ASR与显式映射，错误协议及端点上限拒绝保存', () => {
  const edit = { ...endpoint, id: 'edit', kind: 'image-edit' as const, models: ['gpt-image-1'] };
  const asr = { ...endpoint, id: 'asr', kind: 'audio-transcription' as const, shape: 'openai-transcription' as const, models: ['whisper-1'] };
  const input = { providerId: 'oneapi-fixture', models: ['gpt-image-1'], outputType: () => 'image' as const, baseUrl: endpoint.baseUrl, drafts: {}, endpoints: [edit, asr] };
  const merged = mergeModelGenerationEndpoints(input);
  assert.equal(merged.find(item => item.id === 'edit')?.kind, 'image-edit');
  assert.equal(merged.find(item => item.id === 'asr')?.kind, 'audio-transcription');
  const draft = modelGenerationDraft('oneapi-fixture', 'gpt-image-1', 'image', endpoint.baseUrl, []);
  draft.endpoint.shape = 'openai-speech';
  assert.throws(() => mergeModelGenerationEndpoints({ ...input, drafts: { 'gpt-image-1': draft } }), /协议与输出类型不匹配/);
  draft.endpoint.shape = 'custom'; draft.custom = JSON.stringify({ route: '/generate', auth: 'bearer', body: { model: '$model', prompt: '$prompt' }, output: { encoding: 'url', field: 'data.0.url' } });
  const custom = mergeModelGenerationEndpoints({ ...input, drafts: { 'gpt-image-1': draft } });
  assert.equal(custom.find(item => item.shape === 'custom')?.custom?.route, '/generate');
  draft.custom = '{invalid';
  assert.throws(() => mergeModelGenerationEndpoints({ ...input, drafts: { 'gpt-image-1': draft } }), SyntaxError);
  assert.throws(() => mergeModelGenerationEndpoints({ ...input, models: [], endpoints: Array.from({ length: 33 }, (_, index) => ({ ...asr, id: 'asr-' + index })) }), /最多 32/);
  assert.equal(resolveGenerationPricing({ ...endpoint, providerId: undefined }, 'unpriced').pricing?.amount, 9);
  for (const pricing of [{ amount: -1 }, { amount: Infinity }, { amount: 1, multiplier: 0 }, { amount: 1, multiplier: Infinity }, { amount: Number.MAX_VALUE, multiplier: 2 }]) {
    assert.equal(estimateMediaCost({ currency: 'CNY', unit: 'artifact', ...pricing }, 2), undefined);
  }
  assert.equal(estimateMediaCost(endpoint.pricing, -1), undefined);
});

test('多重绑定和非法自定义映射明确失败，不自动选择付费路由', () => {
  assert.throws(() => modelGenerationDraft('oneapi-fixture', 'gpt-image-1', 'image', endpoint.baseUrl, [endpoint, { ...endpoint, id: 'duplicate' }]), /多个生成协议/);
  const draft = modelGenerationDraft('oneapi-fixture', 'video-alias', 'video', endpoint.baseUrl, []);
  draft.endpoint.enabled = true;
  assert.throws(() => mergeModelGenerationEndpoints({ providerId: 'oneapi-fixture', models: ['video-alias'], outputType: () => 'video', baseUrl: endpoint.baseUrl, drafts: { 'video-alias': draft }, endpoints: [] }), /映射/);
});

test('逐模型价格与倍率按密钥组隔离，并覆盖旧端点价', () => {
  saveProviderOverride('oneapi-fixture', { pricing: { 'gpt-image-1': { currency: 'CNY', multiplier: 2,
    media: { amount: 0.3, currency: 'CNY', unit: 'artifact' } }, 'other-image': { currency: 'CNY', multiplier: 4,
    media: { amount: 0.5, currency: 'USD', unit: 'second' } } } });
  saveProviderOverride('oneapi-other', { pricing: { 'gpt-image-1': { currency: 'CNY', multiplier: 3, media: { amount: 1, currency: 'CNY', unit: 'artifact' } } } });
  assert.equal(estimateMediaCost(resolveGenerationPricing(endpoint, 'gpt-image-1').pricing, 1), 0.6);
  assert.equal(estimateMediaCost(resolveGenerationPricing(endpoint, 'other-image').pricing, 5), 10);
  assert.equal(estimateMediaCost(resolveGenerationPricing({ ...endpoint, providerId: 'oneapi-other' }, 'gpt-image-1').pricing, 1), 3);
  saveProviderOverride('oneapi-fixture', { pricing: { 'gpt-image-1': { currency: 'CNY', media: null } } });
  assert.equal(resolveGenerationPricing(endpoint, 'gpt-image-1').pricing, undefined);
});

test('媒体价格草稿独立保留零、未知、单位和倍率', () => {
  assert.equal(toPricingDraft({ currency: 'CNY', media: { amount: 1, currency: 'CNY', unit: 'artifact', multiplier: 2 } }).multiplier, '2');
  assert.equal(toPricingDraft({ currency: 'CNY', multiplier: 3, media: { amount: 1, currency: 'CNY', unit: 'artifact', multiplier: 2 } }).multiplier, '3');
  const price = parsePricingDraft({ ...toPricingDraft(), mediaAmount: '0.25', mediaCurrency: 'CNY', mediaUnit: 'artifact', multiplier: '1.5' });
  assert.deepEqual(price?.media, { amount: 0.25, currency: 'CNY', unit: 'artifact' });
  assert.equal(price?.multiplier, 1.5);
  assert.deepEqual(parsePricingDraft(toPricingDraft(price)), price);
  assert.equal(parsePricingDraft({ ...toPricingDraft(), mediaAmount: '' })?.media, null);
  assert.equal(parsePricingDraft({ ...toPricingDraft(), mediaAmount: '0' })?.media?.amount, 0);
  assert.throws(() => parsePricingDraft({ ...toPricingDraft(), mediaAmount: '-1' }), /媒体单价/);
  assert.equal(estimateMediaCost(undefined, 1), undefined);
  assert.equal(estimateMediaCost({ amount: 1, currency: 'CNY', unit: 'second' }, undefined), undefined);
});

test('媒体不污染 Token，人民币汇总、美元独立持久化和导出', () => {
  const now = Date.now();
  const base = { providerId: 'fixture', model: 'image', probe: false, durationMs: 1,
    outcome: 'success' as const, usage: { inputTokens: 0, outputTokens: 0, estimated: true } };
  let ledger = appendUsage(parseUsageLedger(null), { ...base, mediaCost: { amount: 0.6, currency: 'CNY' } }, 'generation', 'session', undefined, now);
  ledger = appendUsage(ledger, { ...base, mediaCost: { amount: 0.2, currency: 'USD' } }, 'generation', 'session', undefined, now);
  ledger = parseUsageLedger(JSON.stringify(ledger));
  const total = summarizeUsage(ledger, 'model', 7, now).total;
  assert.equal(total.cost, 0.6); assert.equal(total.usdCost, 0.2);
  assert.equal(total.inputTokens + total.outputTokens, 0);
  assert.equal(total.unpricedRequests, 1); assert.equal(total.estimatedRequests, 2);
  assert.match(exportUsage(ledger, 'json', 7, now), /"usdCost": 0.2/);
  assert.match(exportUsage(ledger, 'csv', 7, now), /usdCost/);
  assert.throws(() => appendUsage(ledger, { ...base, mediaCost: { amount: -1, currency: 'CNY' } }, 'generation'), /媒体费用/);
  assert.throws(() => appendUsage(ledger, { ...base, mediaCost: { amount: 1, currency: 'CNY' } }, 'chat'), /媒体费用/);
});
