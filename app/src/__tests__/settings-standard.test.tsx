import './ssr-css-loader';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
Object.assign(globalThis, { React });
const { SettingsDisclosure } = await import('../components/SettingsDisclosure');

test('统一设置卡片使用真实 Accordion 语义，折叠仍保留草稿控件', () => {
  for (const open of [false, true]) {
    const html = renderToStaticMarkup(<SettingsDisclosure label="连接诊断与自动路由" icon="i-gear" open={open}>
      <input aria-label="保留的草稿" defaultValue="尚未保存" />
    </SettingsDisclosure>);
    assert.match(html, new RegExp(`aria-expanded="${open}"`));
    assert.match(html, /aria-controls=/);
    assert.match(html, /role="region"/);
    assert.match(html, /尚未保存/);
    assert.equal(/hidden=""/.test(html), !open);
    assert.doesNotMatch(html, /<details|<summary/);
  }
});

test('关于去掉重复更新卡片，开发者去掉外层专业选项，Trace 保留等宽两列', () => {
  const read = (file: string) => readFileSync(new URL('../components/' + file, import.meta.url), 'utf8');
  assert.doesNotMatch(read('AboutUpdate.tsx'), /官网版本更新|<h3>/);
  assert.match(read('AboutUpdate.tsx'), /about-hero[\s\S]*about-check-update/);
  assert.doesNotMatch(read('Modals.tsx'), /更多专业选项|className="about-latest"/);
  assert.match(read('Modals.tsx'), /<VersionHistory entries=\{VERSION_HISTORY.slice\(1\)\}/);
  assert.match(read('ModelTraceSettings.tsx'), /trace-settings-fields grid grid-cols-2 gap-4/);
  for (const label of ['供应商与多密钥', '失败计数', '连接诊断与自动路由']) {
    assert.match(read('ModalModels.tsx'), new RegExp(`<SettingsDisclosure[^>]*label=(?:"${label}"|\\{<>${label})`));
  }
  assert.match(read('ModalModels.tsx'), /<ModelSettingsDrawer/);
});
