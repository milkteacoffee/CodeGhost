import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import './ssr-css-loader';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { colorContrast, normalizeThemeMode, resolveAppearance } from '../api/appearance';
import { Input, Textarea } from '../components/ui/Input';
const { usageTrendArea } = await import('../components/UsageProviderTrend');

Object.assign(globalThis, { React });

test('已移除的极简与非法主题迁移为深色，不改变有效模式', () => {
  for (const mode of ['minimal', '', null, undefined, {}, 'unknown']) assert.equal(normalizeThemeMode(mode), 'dark');
  for (const mode of ['dark', 'light', 'custom'] as const) assert.equal(normalizeThemeMode(mode), mode);
  const base = { themeMode: 'dark' as const, themeColor: '#123456', accentColor: '#987abc', textSize: 'large' as const };
  assert.deepEqual(resolveAppearance({ ...base, themeMode: 'minimal' as never }), resolveAppearance(base));
  const ui = readFileSync(new URL('../components/Modals.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /极简深色|value="minimal"/);
  const store = readFileSync(new URL('../store/store.tsx', import.meta.url), 'utf8');
  assert.match(store, /themeMode: normalizeThemeMode\(prefs.themeMode\)/);
});

test('主操作在亮暗与极端强调色下均可辨认，文字保持对比度', () => {
  for (const themeMode of ['dark', 'light', 'custom'] as const) {
    for (const themeColor of ['#09090b', '#ffffff', '#818181']) {
      for (const accentColor of ['#000000', '#ffffff', '#3ec6ff', '#818181']) {
        const tokens = resolveAppearance({ themeMode, themeColor, accentColor });
        assert.equal(tokens['--accent-solid'], accentColor);
        assert.ok(colorContrast(tokens['--action-primary'], tokens['--action-on']) >= 4.5);
        assert.ok(colorContrast(tokens['--action-primary'], tokens['--surface-1']) >= 3);
        for (const key of ['--shadow-card', '--shadow-input', '--focus-ring', '--surface-input']) assert.ok(tokens[key]);
        for (const key of ['--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5']) {
          assert.ok(colorContrast(tokens[key], tokens['--surface-1']) >= 3);
        }
      }
    }
  }
});

test('共享输入控件保留标签、受控值、禁用与校验语义', () => {
  const input = renderToStaticMarkup(<Input aria-label="接口地址" value="https://example.test/v1" disabled aria-invalid="true" readOnly />);
  assert.match(input, /cg-field-control/); assert.match(input, /aria-label="接口地址"/);
  assert.match(input, /disabled=""/); assert.match(input, /aria-invalid="true"/); assert.match(input, /https:\/\/example.test/);
  const textarea = renderToStaticMarkup(<Textarea aria-label="反馈内容" required minLength={10} defaultValue="合成反馈" />);
  assert.match(textarea, /<textarea/); assert.match(textarea, /required=""/); assert.match(textarea, /minLength="10"/i); assert.match(textarea, /合成反馈/);
});

test('渐变面积遇未定价数据断开，不连接未知区间或产生非法坐标', () => {
  assert.equal(usageTrendArea([], 4), ''); assert.equal(usageTrendArea([null, null], 4), '');
  const segments = usageTrendArea([1, 2, null, 3, 0], 4);
  assert.equal((segments.match(/M/g) ?? []).length, 2); assert.equal((segments.match(/Z/g) ?? []).length, 2);
  for (const data of [[0], [1], [null, 0, null], [1, 2, 3]]) assert.doesNotMatch(usageTrendArea(data, 4), /NaN|Infinity|undefined/);
});
