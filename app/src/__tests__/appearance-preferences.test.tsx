import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppProvider, initialState, reducer, useAppSnapshot } from '../store/store';
import { cliPreference } from '../api/cliPreferences';
import { flushPersistentKv } from '../api/persistentKv';
import { DEFAULT_APPEARANCE } from '../api/appearance';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });
const key = 'codeghost.prefs.v1';
test('快速调整多个外观字段不依赖上一帧闭包，合并 CLI 的其他选项', async () => {
  let state = initialState;
  for (const field of ['acrylic', 'reducedMotion', 'highContrast'] as const) state = reducer(state,
    { type: 'SET_APPEARANCE', payload: { appearance: { [field]: true } } });
  assert.equal(state.appearance.acrylic, true); assert.equal(state.appearance.reducedMotion, true);
  assert.equal(state.appearance.highContrast, true);
  await flushPersistentKv();
  storage.set(key, JSON.stringify({ appearance: { ...DEFAULT_APPEARANCE, codeTheme: 'dracula' } }));
  state = reducer(state, { type: 'SET_APPEARANCE', payload: { appearance: { radius: 'large' } } });
  await flushPersistentKv();
  assert.equal(JSON.parse(storage.get(key)!).appearance.codeTheme, 'dracula');
  const synced = reducer(state, { type: 'SYNC_MODEL_PREFERENCE', payload: { themeMode: 'oled', appearance: { ...DEFAULT_APPEARANCE, codeFont: 'fira' } } });
  assert.equal(synced.themeMode, 'oled'); assert.equal(synced.appearance.codeFont, 'fira');
});
function Probe() { return createElement('output', null, useAppSnapshot()().textSize); }
const render = () => renderToStaticMarkup(createElement(AppProvider, null, createElement(Probe)));

test('新版外观读取归一化，旧历史导航和外部完整选模偏好仍兼容', () => {
  storage.set(key, JSON.stringify({ appearance: { ...DEFAULT_APPEARANCE, codeFont: 'fira' } }));
  function AppearanceProbe() { return createElement('output', null, useAppSnapshot()().appearance.codeFont); }
  assert.equal(renderToStaticMarkup(createElement(AppProvider, null, createElement(AppearanceProbe))), '<output>fira</output>');
  assert.equal(reducer(initialState, { type: 'SET', payload: { sideTab: 'history' } }).sideTab, 'sessions');
  const synced = reducer(initialState, { type: 'SYNC_MODEL_PREFERENCE', payload: { providerId: 'lmstudio', model: 'fixture' } });
  assert.equal(synced.providerId, 'lmstudio'); assert.equal(synced.model, 'fixture');
  assert.equal(reducer(synced, { type: 'SYNC_MODEL_PREFERENCE', payload: { providerId: 'other' } }).model, 'fixture');
});

test('旧偏好和非法字号保持标准，重启读取大字号不丢失', () => {
  for (const textSize of [undefined, 'invalid', 1000, null]) {
    storage.set(key, JSON.stringify({ textSize })); assert.equal(render(), '<output>standard</output>');
  }
  storage.set(key, JSON.stringify({ textSize: 'large' })); assert.equal(render(), '<output>large</output>');
});

test('更改字号只合并当前字段，不覆盖模型与其他偏好', async () => {
  storage.set(key, JSON.stringify({ model: 'synthetic-only-model', themeMode: 'light' }));
  const state = reducer(initialState, { type: 'SET', payload: { textSize: 'large' } });
  assert.equal(state.textSize, 'large'); await flushPersistentKv();
  const saved = JSON.parse(storage.get(key)!); assert.equal(saved.textSize, 'large');
  assert.equal(saved.model, 'synthetic-only-model'); assert.equal(saved.themeMode, 'light');
});

test('CLI字号合同与桌面一致，非法值不写入偏好', async () => {
  const saved = storage.get(key);
  assert.equal((await cliPreference('set', 'textSize', 'huge')).exitCode, 2);
  assert.equal(storage.get(key), saved);
  assert.equal((await cliPreference('set', 'textSize', 'standard')).success, true);
  assert.equal((await cliPreference('get', 'textSize')).value, 'standard');
});

function ThemeProbe() { return createElement('output', null, useAppSnapshot()().themeMode); }
test('旧极简偏好迁移为深色，CLI不再接受已移除主题', async () => {
  storage.set(key, JSON.stringify({ themeMode: 'minimal', model: 'synthetic-model' }));
  assert.equal(renderToStaticMarkup(createElement(AppProvider, null, createElement(ThemeProbe))), '<output>dark</output>');
  const previous = storage.get(key);
  assert.equal((await cliPreference('get', 'themeMode')).value, 'dark');
  assert.equal((await cliPreference('set', 'themeMode', 'minimal')).exitCode, 2);
  assert.equal(storage.get(key), previous);
  assert.equal((await cliPreference('set', 'themeMode', 'dark')).success, true);
  assert.equal(JSON.parse(storage.get(key)!).model, 'synthetic-model');
});

test('旧自定义背景不再启用，系统模式可持久化，CLI拒绝继续设置背景颜色', async () => {
  storage.set(key, JSON.stringify({ themeMode: 'custom', themeColor: '#ff00ff', model: 'synthetic-model' }));
  assert.equal(renderToStaticMarkup(createElement(AppProvider, null, createElement(ThemeProbe))), '<output>dark</output>');
  assert.equal((await cliPreference('get', 'themeMode')).value, 'dark');
  const before = storage.get(key);
  assert.equal((await cliPreference('set', 'themeMode', 'custom')).exitCode, 2);
  assert.equal((await cliPreference('set', 'themeColor', '#ffffff')).exitCode, 2);
  assert.equal(storage.get(key), before);
  assert.equal((await cliPreference('set', 'themeMode', 'system')).success, true);
  assert.equal(renderToStaticMarkup(createElement(AppProvider, null, createElement(ThemeProbe))), '<output>system</output>');
  assert.equal(JSON.parse(storage.get(key)!).model, 'synthetic-model');
  assert.equal(JSON.parse(storage.get(key)!).themeColor, '#ff00ff');
});
