import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolveAppearance, resolveThemeMode, normalizeThemeMode, colorContrast, type AppearancePreferences } from '../api/appearance';

const base: AppearancePreferences = { themeMode: 'dark', themeColor: '#0a0e17', accentColor: '#3ec6ff' };

test('默认与浅色主题的层次来自共享语义色，静态首屏与运行时一致', () => {
  const css = readFileSync(new URL('../design.css', import.meta.url), 'utf8');
  const dark = css.slice(css.indexOf(':root {'), css.indexOf('#app[data-theme="light"]'));
  const light = css.slice(css.indexOf('#app[data-theme="light"]'), css.indexOf('\n* {'));
  for (const [themeMode, source] of [['dark', dark], ['light', light]] as const) {
    const tokens = resolveAppearance({ ...base, themeMode });
    for (const token of ['--canvas', '--surface-1', '--surface-2', '--surface-3', '--surface-shell', '--hairline', '--hairline-2']) {
      assert.equal(source.match(new RegExp(token + ':\\s*(#[a-f0-9]+)'))?.[1], tokens[token], token);
    }
    assert.notEqual(tokens['--canvas'], tokens['--surface-shell']);
    assert.notEqual(tokens['--surface-1'], tokens['--surface-2']);
    assert.ok(colorContrast(tokens['--ink'], tokens['--canvas']) > colorContrast(tokens['--ink-3'], tokens['--canvas']));
  }
});

test('材质令牌具有独立面板、弱边框和亮暗遮罩，正文在控件背景上清晰', () => {
  for (const themeMode of ['dark', 'light', 'system'] as const) {
    for (const themeColor of ['#09090b', '#ffffff', '#818181']) {
      const tokens = resolveAppearance({ ...base, themeMode, themeColor });
      for (const name of ['--border-subtle', '--surface-control', '--overlay', '--shadow-dialog', '--edge-highlight']) assert.ok(tokens[name], name);
      assert.notEqual(tokens['--surface-control'], tokens['--surface-1']);
      for (const name of ['--ink', '--ink-2', '--ink-3']) assert.ok(colorContrast(tokens[name], tokens['--surface-control']) >= 4.5, themeMode + ' ' + name);
    }
  }
});

test('三种模式主按钮和开关保持用户选择，不把默认青色偷偷替换为蓝色', () => {
  for (const themeMode of ['dark', 'light', 'system'] as const) {
    for (const accentColor of ['#3ec6ff', '#AB22EF', '#ffffff', '#000000', '#818181', '#ff0000']) {
      const tokens = resolveAppearance({ ...base, themeMode, accentColor });
      assert.equal(tokens['--accent-solid'], accentColor.toLowerCase());
      assert.ok(colorContrast(tokens['--accent-solid'], tokens['--accent-on']) >= 4.5, accentColor);
      assert.notEqual(tokens['--accent-solid-hover'], tokens['--accent-solid']);
    }
  }
});

test('受控明暗与跟随系统模式保证正文、辅助文字和状态的对比度，旧底色不再参与计算', () => {
  for (const themeMode of ['dark', 'light', 'system'] as const) {
    for (const themeColor of ['#ffffff', '#000000', '#f2f4ff', '#686868', '#818181', '#ff00cc', '#00ffaa']) {
      const tokens = resolveAppearance({ ...base, themeMode, themeColor });
      for (const foreground of ['--ink', '--ink-2', '--ink-3', '--ink-4', '--accent', '--think', '--success', '--warning', '--danger', '--content-code']) {
        for (const background of ['--canvas', '--surface-1', '--surface-2', '--surface-3', '--surface-shell', '--selection-bg']) {
          assert.ok(colorContrast(tokens[foreground], tokens[background]) >= 4.5, [themeMode, themeColor, foreground, background].join(' '));
        }
      }
    }
  }
});

test('非法持久化颜色回退且不注入CSS，大字号具有完整正文与控件标尺', () => {
  const invalid = resolveAppearance({ ...base, themeMode: 'custom' as never, themeColor: 'var(--secret)', accentColor: 'red; color: transparent' });
  assert.equal(invalid['--canvas'], '#09090b');
  assert.equal(invalid['--accent-solid'], '#3ec6ff');
  assert.equal(invalid['--text-body'], '15px');
  const large = resolveAppearance({ ...base, textSize: 'large' });
  assert.equal(large['--text-body'], '17px');
  assert.equal(large['--text-control'], '16px');
  assert.equal(large['--text-caption'], '14px');
  assert.equal(invalid['--text-control'], '14px');
  assert.equal(large['--text-section'], '18px');
  assert.equal(large['--text-heading'], '22px');
  assert.equal(resolveAppearance({ ...base, themeMode: 'custom' as never, themeColor: '#ffffff' }).colorScheme, 'dark');
  assert.equal(resolveAppearance({ ...base, themeMode: 'minimal' as never }).colorScheme, 'dark');
});

test('四种界面模式，跟随系统即时解析且不改变显式明暗选择，旧自定义安全回退', () => {
  for (const value of [undefined, null, 'custom', 'minimal', 'invalid', 1]) assert.equal(normalizeThemeMode(value), 'dark');
  for (const mode of ['dark', 'light', 'system', 'oled'] as const) assert.equal(normalizeThemeMode(mode), mode);
  for (const systemDark of [true, false]) {
    assert.equal(resolveThemeMode('system', systemDark), systemDark ? 'dark' : 'light');
    assert.equal(resolveThemeMode('dark', systemDark), 'dark'); assert.equal(resolveThemeMode('light', systemDark), 'light');
    assert.equal(resolveThemeMode('oled', systemDark), 'dark');
    assert.deepEqual(resolveAppearance({ ...base, themeMode: 'system' }, systemDark), resolveAppearance({ ...base, themeMode: systemDark ? 'dark' : 'light' }));
  }
});
