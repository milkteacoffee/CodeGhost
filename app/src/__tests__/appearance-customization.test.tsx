import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_APPEARANCE, normalizeAppearanceOptions, resolveAppearance, resolveThemeMode, normalizeThemeMode, colorContrast } from '../api/appearance';
const { AppearanceSettings } = await import('../components/AppearanceSettings');

test('旧偏好、非法类型和 CSS 注入回退为白名单默认值', () => {
  for (const input of [undefined, null, false, [], 'bad']) assert.deepEqual(normalizeAppearanceOptions(input), DEFAULT_APPEARANCE);
  const invalid = normalizeAppearanceOptions({ density: 'huge', codeFont: 'url(secret)', acrylic: 'true', reducedMotion: true, injected: 'x' });
  assert.deepEqual(invalid, { ...DEFAULT_APPEARANCE, reducedMotion: true });
});

test('OLED 持久化为独立模式，显示与系统无关，文字维持对比度', () => {
  assert.equal(normalizeThemeMode('oled'), 'oled'); assert.equal(resolveThemeMode('oled', false), 'dark');
  const tokens = resolveAppearance({ themeMode: 'oled', themeColor: '', accentColor: '#8b5cf6' });
  assert.equal(tokens['--canvas'], '#000000');
  assert.ok(colorContrast(tokens['--ink-3'], tokens['--surface-1']) >= 4.5);
});

test('所有密度、字体、主题、字号、行距、圆角和滚动条可即时映射', () => {
  const defaults = { themeMode: 'dark' as const, themeColor: '', accentColor: '#3b82f6' };
  const first = resolveAppearance({ ...defaults, appearance: { ...DEFAULT_APPEARANCE } });
  const alternate = resolveAppearance({ ...defaults, appearance: { density: 'comfortable', codeFont: 'jetbrains', codeTheme: 'dracula',
    uiFont: 'inter', textScale: 'extra-large', lineHeight: 'comfortable', radius: 'large', scrollbars: 'hidden',
    acrylic: true, reducedMotion: true, highContrast: true } });
  for (const key of ['--appearance-section-gap', '--appearance-row-height', '--code-background', '--font-code', '--font-ui',
    '--text-body', '--reading-line-height', '--component-radius', '--scrollbar-size', '--material-blur', '--motion-duration', '--ink-3']) {
    assert.notEqual(first[key], alternate[key], key);
  }
  for (const codeFont of ['system', 'fira', 'cascadia'] as const) assert.ok(resolveAppearance({ ...defaults, appearance: { ...DEFAULT_APPEARANCE, codeFont } })['--font-code']);
  assert.equal(resolveAppearance({ ...defaults, themeMode: 'light', appearance: { ...DEFAULT_APPEARANCE, highContrast: true } })['--ink'], '#111111');
});

test('两端共用四组设置，所有控件有可读标签且包含真实 Markdown 代码预览', () => {
  const html = renderToStaticMarkup(<AppearanceSettings value={{ themeMode: 'oled', themeColor: '', accentColor: '#8b5cf6',
    appearance: { ...DEFAULT_APPEARANCE, codeFont: 'jetbrains', codeTheme: 'dracula' } }} onChange={() => {}} />);
  for (const label of ['显示偏好', '排版与字体', '布局与密度', '动效与无障碍', 'OLED 纯黑', 'JetBrains Mono', 'Dracula', 'const ghost', '高对比度']) assert.ok(html.includes(label), label);
  assert.match(html, /aria-label="魅紫" aria-pressed="true"/);
});

test('主题在折叠组之前直接可选，工作台缩略图使用真实主题色和当前强调色', () => {
  for (const themeMode of ['system', 'light', 'dark', 'oled'] as const) {
    const value = { themeMode, themeColor: '', accentColor: '#b7128c', appearance: { ...DEFAULT_APPEARANCE, highContrast: true } };
    const html = renderToStaticMarkup(<AppearanceSettings value={value} onChange={() => assert.fail('渲染不能自行写入偏好')} />);
    const preview = html.slice(0, html.indexOf('settings-disclosure'));
    assert.match(preview, /role="radiogroup" aria-label="界面模式"/);
    const choices = preview.match(/<input [^>]*type="radio"[^>]*>/g) ?? [];
    assert.equal(choices.length, 4);
    assert.equal(new Set(choices.map(input => input.match(/name="([^"]+)"/)?.[1])).size, 1);
    assert.deepEqual(choices.filter(input => input.includes('checked=""')).map(input => input.match(/value="([^"]+)"/)?.[1]), [themeMode]);
    for (const label of ['跟随系统', '浅色', '深色', 'OLED 纯黑']) assert.ok(preview.includes(label), label);
    for (const mode of ['light', 'dark', 'oled'] as const) {
      const tokens = resolveAppearance({ ...value, themeMode: mode });
      assert.ok(preview.includes('fill="' + tokens['--canvas'] + '"'));
      assert.ok(preview.includes('fill="' + tokens['--surface-shell'] + '"'));
    }
    assert.equal(preview.match(/<svg viewBox="0 0 160 90" aria-hidden="true"/g)?.length, 5, '跟随系统展示明暗两种工作台');
    assert.ok(preview.includes('fill="#b7128c"'));
    assert.doesNotMatch(html, /role="combobox"[^>]*aria-label="界面模式"/);
  }
});
