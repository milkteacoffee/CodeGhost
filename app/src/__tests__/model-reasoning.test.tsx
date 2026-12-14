import assert from 'node:assert/strict';
import './ssr-css-loader';
import { test } from 'node:test';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getReasoningCapability, reasoningCapability, reasoningLabel, reasoningOptions, selectedReasoningLevel } from '../api/modelReasoning';
import { saveProviderOverride } from '../api/providerConfig';
import { providerById } from '../data/providers';
const storage = new Map<string, string>();
Object.assign(globalThis, { React: { createElement, Fragment }, localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });
const { ModelReasoningControls } = await import('../components/ModelReasoningControls');
const { ModelPricingSettings } = await import('../components/ModelPricingSettings');
const { ProviderMark } = await import('../components/ProviderMark');
const { IconSprite } = await import('../components/Icons');

const markup = (model: string, protocol: 'openai' | 'anthropic' = 'openai') => renderToStaticMarkup(createElement(ModelReasoningControls, {
  capability: reasoningCapability(model, protocol), thinking: true, power: '极限', onChange: () => undefined,
}));

test('DeepSeek V4.1 中转模型只展示真实低高最高，不展示虚假中超高极限', () => {
  const capability = reasoningCapability('deepseek/deepseek-v4.1-flash', 'openai');
  assert.deepEqual(capability.levels, ['低', '高', '最高']);
  const html = markup('deepseek-v4.1-flash');
  for (const label of ['低', '高', '最高']) assert.ok(html.includes(`aria-label="${label}思考"`));
  for (const label of ['中', '超高', '极限']) assert.ok(!html.includes(`aria-label="${label}思考"`));
  assert.equal(selectedReasoningLevel(capability, '极限'), '高');
  assert.equal(reasoningLabel(capability, true, '极限'), '高');
  assert.deepEqual(reasoningOptions(capability, 'openai', '最高'), { thinking: { type: 'enabled' }, reasoning_effort: 'max' });
  assert.deepEqual(reasoningOptions(capability, 'responses'), { reasoning: { effort: 'none' } });
});

test('仅开关、始终思考、未知和不支持模型分别呈现，不制造万能六档', () => {
  const toggle = markup('qwen3.7-plus');
  assert.ok(toggle.includes('仅支持开启 / 关闭'));
  assert.match(toggle, /role="switch"/);
  assert.doesNotMatch(toggle, /mp-chip/);
  const always = markup('qwen3-32b-thinking');
  assert.match(always, /始终思考/);
  assert.doesNotMatch(always, /role="switch"|mp-chip/);
  assert.match(markup('unknown-model'), /跟随模型默认/);
  assert.doesNotMatch(markup('unknown-model'), /role="switch"|mp-chip/);
  assert.match(markup('qwen3-coder-plus'), /不支持可调思考/);
  const classic = reasoningCapability('o3', 'openai');
  assert.deepEqual(classic.levels, ['低', '中', '高']);
  assert.equal(classic.canDisable, false);
  assert.deepEqual(reasoningOptions(classic, 'openai'), { reasoning_effort: 'medium' });
});

test('Gemini Pro 不可关闭，Flash 可关闭，Claude 预算不超输出上限', () => {
  assert.equal(reasoningCapability('gemini-2.5-pro', 'openai').canDisable, false);
  assert.equal(reasoningCapability('gemini-2.5-flash', 'openai').canDisable, true);
  const claude = { ...reasoningCapability('claude-sonnet-4-5', 'anthropic'), thinkingBudgetTokens: 2048 };
  assert.equal(claude.kind, 'toggle');
  assert.deepEqual(reasoningOptions(claude, 'anthropic', '高', 1500), { thinking: { type: 'enabled', budget_tokens: 1499 } });
  assert.deepEqual(reasoningOptions(claude, 'anthropic', '高', 1), { thinking: { type: 'disabled' } });
  assert.equal(reasoningCapability('claude-opus-4-6', 'anthropic').kind, 'effort');
  assert.equal(reasoningCapability('qwen3.7-plus', 'anthropic').kind, 'unknown');
});

test('同一中转供应商按模型识别，用户声明优先于目录和名字', () => {
  saveProviderOverride('oneapi', { protocol: 'openai', catalogCapabilities: { alias: { reasoning: 'openai-effort' } },
    modelCapabilities: { alias: { reasoning: 'qwen' } } });
  assert.equal(getReasoningCapability({ providerId: 'oneapi', model: 'alias' }).kind, 'toggle');
  assert.equal(getReasoningCapability({ providerId: 'oneapi', model: 'deepseek-v4.1-flash' }).kind, 'effort');
  assert.equal(getReasoningCapability({ providerId: 'oneapi', model: 'custom-unknown' }).kind, 'unknown');
  assert.deepEqual(reasoningOptions(reasoningCapability('custom', 'openai', 'invalid'), 'openai', '极限'), {});
});

test('计价面板具备模型选择、缓存写入读取及倍率；Gemini 使用离线 SVG', () => {
  const pricing = renderToStaticMarkup(createElement(ModelPricingSettings, { models: ['first', 'second'], defaultModel: 'first', value: {}, onChange: () => undefined }));
  for (const text of ['计价模型', '缓存写入价', '缓存读取（命中）价', '模型倍率', '不再重复计入普通输入']) assert.ok(pricing.includes(text));
  const icon = renderToStaticMarkup(createElement(ProviderMark, { provider: providerById('gemini') }));
  assert.match(icon, /data-provider-brand="gemini"/);
  assert.match(icon, /<svg[^>]*[\s\S]*<path/);
  assert.doesNotMatch(icon, /<img|<use|https?:\/\/(?!www.w3.org)/);
  const sprite = renderToStaticMarkup(createElement(IconSprite));
  assert.doesNotMatch(sprite, /display:none/);
  assert.match(sprite, /position:absolute;width:0;height:0/);
});
