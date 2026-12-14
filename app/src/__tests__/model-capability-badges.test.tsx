import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { modelCapabilityPresentation as present, formatModelContext, modelInputDescription } from '../api/modelCapabilityPresentation';
import { saveProviderOverride } from '../api/providerConfig';
const { ModelCapabilityBadges } = await import('../components/ModelCapabilityBadges');
const { ModelSettingsRow } = await import('../components/ModelSettingsRow');
const { ModelImageInputNotice } = await import('../components/ModelImageInputNotice');

Object.assign(globalThis, { React });
const disk = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => disk.get(key) ?? null, setItem: (key: string, value: string) => disk.set(key, value) } });
const render = (value: ReturnType<typeof present>) => renderToStaticMarkup(<ModelCapabilityBadges value={value} />);

test('文字输出与图片输入分开：视觉徽章不再被文本标签覆盖', () => {
  const value = present('gpt-4o'); const html = render(value);
  assert.equal(value.outputType, 'text'); assert.equal(value.vision, true); assert.match(html, /视觉/); assert.match(html, /128K/);
  assert.doesNotMatch(html, /<button|模型类型：文本|图片生成/); assert.match(modelInputDescription(value), /文本与图片输入/);
});

test('用户显式否定覆盖目录和官方参考，使用当前草稿而非已保存设置', () => {
  const value = present('gpt-4o', { vision: false, contextTokens: 96_000 }, { vision: true, contextTokens: 128_000 });
  assert.equal(value.vision, false); assert.equal(value.visionSource, 'user'); assert.equal(value.contextTokens, 96_000);
  assert.doesNotMatch(render(value), /视觉|待确认/); assert.match(modelInputDescription(value), /不支持图片输入/);
});

test('未知模型不假装纯文本或拥有1M窗口，原型键与恶意名字也安全', () => {
  for (const model of ['unknown-custom', 'constructor', '__proto__', 'untrusted/gpt-4o', '<script>']) {
    const value = present(model); assert.equal(value.vision, undefined, model); assert.equal(value.contextTokens, undefined, model);
    assert.match(render(value), /自动识别/); assert.doesNotMatch(render(value), /1M|视觉|<script>/);
  }
});

test('上下文优先级独立，非法长度不覆盖可信值，不修改传入声明', () => {
  const user = { vision: false, contextTokens: -1 }; const catalog = { contextTokens: 200_000 };
  const before = JSON.stringify({ user, catalog }); const value = present('gpt-4o', user, catalog);
  assert.equal(value.contextTokens, 200_000); assert.equal(value.contextSource, 'catalog'); assert.equal(value.vision, false);
  assert.equal(JSON.stringify({ user, catalog }), before);
  for (const amount of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.equal(present('unknown', { contextTokens: amount }).contextTokens, undefined);
});

test('上下文短格式保留1.05M差别，视觉及旧模型仅为可覆盖参考', () => {
  for (const [n, label] of [[128_000, '128K'], [1_000_000, '1M'], [1_050_000, '1.05M'], [500, '500']] as const) assert.equal(formatModelContext(n), label);
  assert.equal(formatModelContext(-1), ''); assert.equal(present('gpt-6.1-sol').contextTokens, 1_050_000);
  assert.equal(present('gpt-3.5-turbo').vision, false); assert.equal(present('claude-3.5-sonnet').vision, true);
  assert.equal(present('gpt-4o').visionSource, 'reference');
});

test('图片生成、视频、原生多输出均有用途徽章，看图不等于画图', () => {
  const image = present('image-model', {}, {}, { type: 'image', label: '画图' });
  assert.match(render(image), /图片生成/); assert.doesNotMatch(render(image), /支持图片输入/);
  const both = present('native-image-model', { vision: true }, {}, { type: 'text', types: ['text', 'image'], label: '文本 / 画图' });
  assert.match(render(both), /视觉/); assert.match(render(both), /图片生成/);
  assert.match(render(present('video', {}, {}, { type: 'video', label: '视频' })), /视频/);
});

test('设置行保留复选框、品牌、默认与独立编辑删除，无大文本类型按钮', () => {
  const html = renderToStaticMarkup(<ModelSettingsRow model="gpt-4o" selected isDefault capabilities={present('gpt-4o')} types={['text']}
    testDisabled onToggle={() => {}} onDefault={() => {}} onEdit={() => {}} onRemove={() => {}} />);
  for (const text of ['type="checkbox"', 'data-model-brand="openai"', '当前默认模型', '编辑 gpt-4o 的能力', '移除可用模型 gpt-4o', '视觉', '128K']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /model-output-text|>文本<|>测试连接<|mm-model-purpose/);
});

test('图片提示区分明确不支持与未知，视觉或生成模型不受错误提示干扰', () => {
  saveProviderOverride('capability-fixture', { models: ['text', 'vision', 'unknown', 'image'],
    modelCapabilities: { text: { vision: false }, vision: { vision: true }, image: { outputType: 'image' } } });
  const notice = (model: string, hasImages = true) => renderToStaticMarkup(<ModelImageInputNotice selection={{ providerId: 'capability-fixture', model }} hasImages={hasImages} onChooseModel={() => {}} />);
  assert.match(notice('text'), /不支持图片输入/); assert.match(notice('unknown'), /尚未确认/); assert.match(notice('text'), /附件已保留/);
  for (const model of ['vision', 'image']) assert.equal(notice(model), ''); assert.equal(notice('text', false), '');
});

test('真实输入区复用提示组件，保留剪贴板附件路径，不增加能力探测请求', () => {
  const source = readFileSync(new URL('../components/Chat.tsx', import.meta.url), 'utf8');
  assert.match(source, /<ModelImageInputNotice selection=\{modelSelection\}/); assert.match(source, /void addClipboardFiles\(files\)/);
  const component = readFileSync(new URL('../components/ModelImageInputNotice.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(component, /fetch\(|testProviderConnection|setAttachments|APPEND_SESSION_MESSAGE/);
});
