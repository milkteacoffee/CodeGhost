import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { PROVIDERS } from '../data/providers';
import { PROVIDER_ICON_COLORS, providerIconColorStyle } from '../components/providerIconPalette';
Object.assign(globalThis, { React });
const { ProviderIcon } = await import('../components/ProviderIcon');
const { ProviderBrandIcon } = await import('../components/ProviderBrandIcon');
const { ModelBrandIcon } = await import('../components/ModelBrandIcon');
const { ProviderOption } = await import('../components/ProviderOption');

test('指定七组品牌原色固定，官方渠道默认16px且仅使用包内SVG', () => {
  assert.deepEqual(Object.fromEntries(['ollama', 'anthropic', 'gemini', 'deepseek', 'qwen', 'minimax', 'openai']
    .map(id => [id, PROVIDER_ICON_COLORS[id]])), { ollama: '#0268CA', anthropic: '#D97757', gemini: '#8E75B2',
    deepseek: '#5786FE', qwen: '#6950EF', minimax: '#E73562', openai: '#10A37F' });
  for (const provider of [...PROVIDERS.filter(item => item.type === 'official'), { id: 'ollama' }, { id: 'claude' }]) {
    const html = renderToStaticMarkup(<ProviderIcon provider={provider.id} />);
    assert.match(html, /width:16px;height:16px/);
    assert.match(html, /width="16"/);
    assert.match(html, /height="16"/);
    assert.match(html, /<path/);
    assert.match(html, /data-brand-variant="color"/);
    assert.ok(html.includes('--brand-color:' + PROVIDER_ICON_COLORS[provider.id]));
    assert.doesNotMatch(html, /<img|<use|src="https?:/);
  }
});

test('单色模式保留SVG和旧调用语义，尺寸与样式由统一组件负责', () => {
  for (const variant of ['color', 'mono'] as const) {
    const direct = renderToStaticMarkup(<ProviderIcon provider="ollama" variant={variant} size={24} className="fixture" />);
    const legacy = renderToStaticMarkup(<ProviderBrandIcon providerId="ollama" variant={variant} size={24} className="fixture" />);
    assert.equal(direct, legacy);
    assert.match(direct, /fixture/);
    assert.match(direct, /width="24"/);
    assert.match(direct, /fill="currentColor"/);
    assert.ok(direct.includes('data-brand-variant="' + variant + '"'));
  }
  for (const [size, expected] of [[NaN, 20], [0, 12], [100, 48]]) {
    assert.ok(renderToStaticMarkup(<ProviderIcon provider="openai" size={size} />).includes('width="' + expected + '"'));
  }
});

test('第三方首字和自定义Logo保留，不按名称冒认官方品牌', () => {
  for (const variant of ['color', 'mono'] as const) {
    const relay = renderToStaticMarkup(<ProviderIcon provider="oneapi-test" name="OpenAI中转" variant={variant} />);
    assert.match(relay, />O<\/span>/);
    assert.match(relay, /provider-avatar/);
    assert.doesNotMatch(relay, /--brand-color:|<svg/);
  }
  const custom = renderToStaticMarkup(<ProviderIcon provider="ollama" name="本机"
    logoSrc="data:image/png;base64,iVBORw0KGgo=" />);
  assert.match(custom, /<img/); assert.doesNotMatch(custom, /<svg/);
  for (const id of ['__proto__', 'constructor', 'unknown']) {
    assert.deepEqual(providerIconColorStyle(id), {});
    assert.match(renderToStaticMarkup(<ProviderIcon provider={id} />), /lucide-server/);
  }
});

test('模型系列和供应商共用原色，供下拉列表调用的图标默认16px', () => {
  for (const [modelId, provider] of [['claude-opus', 'anthropic'], ['gpt-4o', 'openai'], ['gemini-pro', 'gemini'],
    ['deepseek-chat', 'deepseek'], ['qwen3:8b', 'qwen'], ['minimax-m2', 'minimax']]) {
    const html = renderToStaticMarkup(<ModelBrandIcon modelId={modelId} variant="mono" size={16} />);
    assert.ok(html.includes('--brand-color:' + PROVIDER_ICON_COLORS[provider]));
    assert.match(html, /data-brand-variant="mono"/);
    assert.match(html, /width="16"/);
  }
  const option = renderToStaticMarkup(<ProviderOption providerId="ollama">Ollama · 本机直连</ProviderOption>);
  assert.match(option, /data-provider-brand="ollama"/);
  assert.match(option, /width="16"/);
  assert.match(option, /provider-option-check/);
  assert.match(option, /Ollama · 本机直连/);
});
