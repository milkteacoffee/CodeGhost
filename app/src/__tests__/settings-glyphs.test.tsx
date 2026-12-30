import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

Object.assign(globalThis, { React });
const { SettingsDisclosure } = await import('../components/SettingsDisclosure');
const { SettingRow } = await import('../components/SettingRow');

function checkGlyph(html: string, name: string) {
  const glyphs = html.match(/<span class="cg-setting-glyph" aria-hidden="true">.*?<\/span>/g) ?? [];
  assert.equal(glyphs.length, 1);
  assert.ok(glyphs[0].includes('lucide-' + name), name);
  assert.doesNotMatch(glyphs[0], /tabindex|aria-label/);
}

test('外观分组、项目规范和记忆分组按操作区分图标，保留折叠语义', () => {
  for (const [label, name, icon] of [
    ['显示偏好', 'monitor'], ['排版与字体', 'type'], ['布局与密度', 'panels-top-left'], ['动效与无障碍', 'accessibility'],
    ['项目事实与历史', 'history', 'i-doc'], ['记忆辅助与迁移', 'database-backup', 'i-doc'], ['代码规范与常用方法', 'file-code-2', 'i-doc'],
  ]) {
    const html = renderToStaticMarkup(<SettingsDisclosure label={label} icon={icon}>内容</SettingsDisclosure>);
    checkGlyph(html, name);
    assert.ok(html.includes('<span>' + label + '</span>'));
    assert.match(html, /aria-expanded="false"/);
  }
});

test('设置行图标独立于控件，保留输入控件名称', () => {
  for (const [title, name] of [
    ['文件工具访问范围', 'folder-lock'], ['允许 Agent 截屏并模拟鼠标键盘', 'mouse-pointer-click'],
    ['高对比度', 'contrast'], ['强调色', 'palette'], ['界面字体', 'type'],
  ]) {
    const html = renderToStaticMarkup(<SettingRow title={title}><input aria-label={title} /></SettingRow>);
    checkGlyph(html, name);
    assert.ok(html.includes('aria-label="' + title + '"'));
  }
});

test('已有图标优先，独立项目工具面板不注入额外的设置图标', () => {
  checkGlyph(renderToStaticMarkup(<SettingsDisclosure label="显示偏好" icon="i-mic">内容</SettingsDisclosure>), 'mic');
  const html = renderToStaticMarkup(<SettingsDisclosure className="project-language-status" label={<>工程状态</>}>内容</SettingsDisclosure>);
  assert.doesNotMatch(html, /cg-setting-glyph/);
});
