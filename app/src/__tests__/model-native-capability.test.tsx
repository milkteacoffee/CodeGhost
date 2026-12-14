import assert from 'node:assert/strict';
import { test } from 'node:test';
import './ssr-css-loader';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { anthropicReasoningHeaders, getReasoningCapability, inferReasoningProfile,
  reasoningCapability, reasoningOptions } from '../api/modelReasoning';
import { saveProviderOverride } from '../api/providerConfig';
import { getModelCapabilities } from '../api/providerCapability';
const { ModelReasoningControls } = await import('../components/ModelReasoningControls');
const { ModelCapabilitySettings } = await import('../components/ModelCapabilitySettings');

Object.assign(globalThis, { React: { createElement, Fragment } });
const storage = new Map<string, string>();
Object.assign(globalThis, { window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });

test('已确认Codex模型识别真实档位与不可关闭约束，不扩张猜测未来别名', () => {
  for (const model of ['gpt-5.2-codex', 'openai/gpt-5.2-codex-2026-01-14', 'gpt-5.3-codex', 'gpt-5.1-codex-max']) {
    const capability = reasoningCapability(model, 'responses');
    assert.deepEqual(capability.levels, ['低', '中', '高', '超高']);
    assert.equal(capability.canDisable, false);
    assert.deepEqual(reasoningOptions(capability, 'responses', '超高'), { reasoning: { effort: 'xhigh' } });
    assert.deepEqual(reasoningOptions(capability, 'responses'), { reasoning: { effort: 'medium' } });
  }
  for (const model of ['gpt-5-codex', 'gpt-5.1-codex', 'gpt-5.1-codex-mini']) {
    assert.equal(inferReasoningProfile(model), 'openai-effort');
  }
  assert.equal(inferReasoningProfile('gpt-5.1'), 'openai-effort-toggle');
  assert.equal(inferReasoningProfile('gpt-5.2'), 'openai-xhigh');
  assert.equal(inferReasoningProfile('gpt-5.2-future'), undefined);
  assert.equal(inferReasoningProfile('gpt-9-codex'), undefined);
  assert.equal(inferReasoningProfile('gpt-5-codex-mini'), undefined);
  assert.equal(reasoningCapability('gpt-5.2-codex', 'anthropic').kind, 'unknown');
});

test('自适应Claude使用原生max，签名/交错思考能力按协议开放', () => {
  for (const model of ['claude-opus-4-6', 'claude-opus-4.6-20260205']) {
    const capability = reasoningCapability(model, 'anthropic');
    assert.deepEqual(capability.levels, ['低', '中', '高', '最高']);
    assert.deepEqual(reasoningOptions(capability, 'anthropic', '最高'),
      { thinking: { type: 'adaptive' }, output_config: { effort: 'max' } });
    assert.deepEqual(reasoningOptions(capability, 'anthropic'), { thinking: { type: 'disabled' } });
    assert.equal(reasoningCapability(model, 'openai').kind, 'unknown');
  }
  const sonnet = reasoningCapability('claude-sonnet-4.6-20260217', 'anthropic');
  assert.deepEqual(sonnet.levels, ['低', '中', '高']);
  assert.deepEqual(reasoningOptions(sonnet, 'anthropic', '最高'),
    { thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } });
  for (const model of ['claude-sonnet-4-5', 'claude-opus-4', 'relay/claude-opus-4-1-20250805']) {
    assert.deepEqual(anthropicReasoningHeaders(model, true, true),
      { 'anthropic-beta': 'interleaved-thinking-2025-05-14' });
    assert.deepEqual(anthropicReasoningHeaders(model, false, true), {});
    assert.deepEqual(anthropicReasoningHeaders(model, true, false), {});
  }
  for (const model of ['claude-3-7-sonnet', 'claude-haiku-4-5', 'claude-opus-4-6', 'unknown']) {
    assert.deepEqual(anthropicReasoningHeaders(model, true, true), {});
  }
});

test('显式能力声明保留优先级，预算只接受有效数值', () => {
  const target = { providerId: 'oneapi', model: 'custom-model' };
  saveProviderOverride('oneapi', { protocol: 'responses', catalogCapabilities: {
    [target.model]: { reasoning: 'openai-effort', maxOutputTokens: 8192, thinkingBudgetTokens: 2048 },
  }, modelCapabilities: {
    [target.model]: { reasoning: 'openai-xhigh-required', maxOutputTokens: 32768, thinkingBudgetTokens: 4096 },
  } });
  assert.equal(getReasoningCapability(target).profile, 'openai-xhigh-required');
  assert.equal(getReasoningCapability(target).thinkingBudgetTokens, 4096);
  assert.equal(getModelCapabilities(target).maxOutputTokens, 32768);
  assert.equal(getModelCapabilities(target).thinkingBudgetTokens, 4096);
  saveProviderOverride('oneapi', { modelCapabilities: {
    [target.model]: { maxOutputTokens: -1, thinkingBudgetTokens: NaN },
  } });
  assert.equal(getModelCapabilities(target).maxOutputTokens, 8192);
  assert.equal(getReasoningCapability(target).thinkingBudgetTokens, undefined);
});

test('模型控件不制造关闭按钮，预算设置保留在既有高级能力面板', () => {
  const controls = renderToStaticMarkup(createElement(ModelReasoningControls, {
    capability: reasoningCapability('gpt-5.2-codex', 'responses'), thinking: false, power: '超高',
    onChange: () => undefined,
  }));
  assert.match(controls, /超高思考/);
  assert.match(controls, /不可关闭/);
  assert.doesNotMatch(controls, /role="switch"/);
  const settings = renderToStaticMarkup(createElement(ModelCapabilitySettings, {
    models: ['fixture'], value: { fixture: { maxOutputTokens: 32768, thinkingBudgetTokens: 8192 } },
    catalog: {}, onChange: () => undefined,
  }));
  for (const text of ['单次输出上限（可选）', '旧版Claude思考预算（可选）', '费用预约', '留空自动配置']) {
    assert.ok(settings.includes(text));
  }
  assert.match(settings, /value="32768"/);
  assert.match(settings, /value="8192"/);
});
