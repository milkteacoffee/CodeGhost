import assert from 'node:assert/strict';
import './ssr-css-loader';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
const { ModelBrandIcon } = await import('../components/ModelBrandIcon');

test('常见系列使用包内真实SVG，离线渲染且不加载全量品牌入口', () => {
  const examples = ['gpt-4o', 'claude-3-opus', 'deepseek-chat', 'glm-4', 'gemini-pro',
    'qwen3.5-plus', 'kimi-k2', 'minimax-m2', 'grok-4', 'llama-3.3', 'mistral-large'];
  for (const modelId of examples) {
    const html = renderToStaticMarkup(createElement(ModelBrandIcon, { modelId }));
    assert.match(html, /<svg /, modelId);
    assert.match(html, /<path /, modelId);
    assert.match(html, /width="20"/);
    assert.match(html, /aria-hidden="true"/);
    assert.doesNotMatch(html, /<img|src=|is-fallback|data-model-brand="unknown"/);
  }
  const source = readFileSync(new URL('../components/ModelBrandIcon.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from ['"]@lobehub\/icons['"]|import\s*\(|fetch\(|https?:/);
  assert.equal((source.match(/from '@lobehub\/icons\/es\/[^']+\/components\/Mono'/g) ?? []).length, 11);
});

test('未知、空白和中文模型均有Avatar，转义文本且保持固定尺寸', () => {
  for (const [modelId, letter] of [['team/custom', 'C'], ['', '?'], ['模型/自定义', '自'], ['<script>', '&lt;']]) {
    const html = renderToStaticMarkup(createElement(ModelBrandIcon, { modelId, size: 16, className: 'fixture' }));
    assert.match(html, /is-fallback/);
    assert.match(html, /fixture/);
    assert.match(html, /data-model-brand="unknown"/);
    assert.match(html, /width:16px;height:16px;font-size:8px/);
    assert.ok(html.includes('>' + letter + '</span>'), html);
    assert.doesNotMatch(html, /<svg|<script>/);
  }
});

test('触发器16px与列表20px统一接入，保留模型选择和连接测试动作', () => {
  const read = (file: string) => readFileSync(new URL('../components/' + file, import.meta.url), 'utf8');
  const composer = read('ComposerControls.tsx');
  const panel = read('ModelPanel.tsx');
  const settings = read('ModalModels.tsx');
  const row = read('ModelSettingsRow.tsx');
  assert.ok(composer.includes('<ModelBrandIcon modelId={selection.model} size={16} />'));
  assert.ok(panel.includes('<ModelBrandIcon modelId={m} size={20} />'));
  assert.ok(settings.includes('<ModelSettingsRow key={model}'));
  assert.ok(row.includes('<ModelBrandIcon modelId={model} size={20} />'));
  assert.ok(row.includes('checked={selected} onChange={onToggle}'));
  assert.ok(settings.includes('onDefault={() => setDefaultModel(model)}'));
  assert.ok(row.includes('<ModelConnectionTest compact model={model}'));
  assert.ok(panel.includes('onClick={() => void pickModel(m)}'));
  assert.ok(panel.includes('aria-pressed={p.id === currentSelection.providerId && m === currentSelection.model}'));
});
