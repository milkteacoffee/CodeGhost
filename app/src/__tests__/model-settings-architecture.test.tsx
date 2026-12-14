import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import './ssr-css-loader';
import { persistentStorage } from '../api/persistentKv';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfig';
import { getReasoningCapability, reasoningOptions } from '../api/modelReasoning';
import { modelOutputProfile } from '../api/modelOutput';
import { mergeModelGenerationEndpoints } from '../api/modelGenerationConfig';
import type { GenerationEndpoint } from '../api/generation/types';
const { ModelGenerationSettings } = await import('../components/ModelGenerationSettings');
const { GenerationSettings } = await import('../components/GenerationSettings');
const { StandaloneModelSettings } = await import('../components/StandaloneModelSettings');
const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });

test('模型专属思考强度持久化、跨供应商隔离，未知和错误档位安全回落', () => {
  persistentStorage.removeItem('codeghost.provider-config.v1');
  saveProviderOverride('oneapi-fixture', { protocol: 'openai', models: ['alias'], modelCapabilities: {
    alias: { reasoning: 'deepseek-effort', reasoningLevel: '最高', contextTokens: 128000 },
  } });
  saveProviderOverride('oneapi-other', { protocol: 'openai', models: ['alias'], modelCapabilities: {
    alias: { reasoning: 'deepseek-effort', reasoningLevel: '低' },
  } });
  const current = getReasoningCapability({ providerId: 'oneapi-fixture', model: 'alias' });
  assert.equal(current.defaultLevel, '最高');
  assert.deepEqual(reasoningOptions(current, 'openai', current.defaultLevel), {
    thinking: { type: 'enabled' }, reasoning_effort: 'max',
  });
  assert.equal(getReasoningCapability({ providerId: 'oneapi-other', model: 'alias' }).defaultLevel, '低');
  saveProviderOverride('oneapi-other', { modelCapabilities: { alias: { reasoning: 'deepseek-effort', reasoningLevel: '中' } } });
  assert.equal(getReasoningCapability({ providerId: 'oneapi-other', model: 'alias' }).defaultLevel, '高');
  assert.equal(getReasoningCapability({ providerId: 'oneapi-other', model: 'missing' }).kind, 'unknown');
  assert.equal(getProviderOverride('oneapi-fixture').modelCapabilities?.alias.contextTokens, 128000);
});

test('固定模型输出配置没有第二个模型选择，所有能力只取当前模型', () => {
  const html = renderToStaticMarkup(createElement(ModelGenerationSettings, {
    providerId: 'oneapi-fixture', models: ['other'], fixedModel: 'gpt-image-1', baseUrl: 'https://example.test/v1',
    capabilities: { 'gpt-image-1': { outputTypes: ['image'] }, other: { outputTypes: ['text'] } }, catalog: {},
    endpoints: [], value: {}, advanced: true, onChange: () => {}, onCapabilitiesChange: () => {},
  }));
  assert.ok(!html.includes('配置模型'));
  assert.ok(html.includes('输出能力（可多选）'));
  assert.ok(html.includes('专用生成模型的协议覆盖'));
  assert.ok(!html.includes('点击底部'));
  assert.ok(!html.includes('3D'));
});

test('多模态声明保留旧接口、音频转写和独立凭据，不能串到另一供应商', () => {
  const standalone: GenerationEndpoint = { id: 'independent', kind: 'audio-transcription', label: '转写',
    baseUrl: 'https://example.test/v1', shape: 'openai-transcription', models: ['whisper'], enabled: false, verified: false };
  const bound: GenerationEndpoint = { id: 'other-provider', providerId: 'oneapi-other', kind: 'image', label: '图片',
    baseUrl: 'https://other.test/v1', shape: 'openai-images', models: ['image-alias'], enabled: false, verified: false };
  const result = mergeModelGenerationEndpoints({ providerId: 'oneapi-fixture', models: ['text'], outputType: () => 'text',
    baseUrl: 'https://current.test/v1', drafts: {}, endpoints: [standalone, bound] });
  assert.deepEqual(result, [standalone, bound]);
  assert.deepEqual(modelOutputProfile('oneapi-other', 'image-alias', { capabilities: {}, catalog: {}, endpoints: result }).types, ['image']);
  assert.deepEqual(modelOutputProfile('oneapi-fixture', 'image-alias', { capabilities: {}, catalog: {}, endpoints: result }).types, ['text']);
});

test('独立转写出现在模型列表，固定端点编辑移除旧选择器和手动保存入口', () => {
  const endpoint: GenerationEndpoint = { id: 'independent', kind: 'audio-transcription', label: '转写连接',
    baseUrl: 'https://example.test/v1', shape: 'openai-transcription', models: ['whisper'], enabled: false, verified: false };
  const list = renderToStaticMarkup(createElement(StandaloneModelSettings, { endpoint }));
  assert.ok(list.includes('编辑 whisper 的能力'));
  assert.ok(list.includes('音频转文字'));
  const html = renderToStaticMarkup(createElement(GenerationSettings, { initialEndpoint: endpoint, simplified: true, fixedEndpoint: true }));
  assert.ok(!html.includes('已保存生成端点'));
  assert.ok(!html.includes('保存配置与密钥</button>'));
  assert.ok(html.includes('自动保存'));
  assert.ok(html.includes('生成端点ID'));
});
