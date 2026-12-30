import './ssr-css-loader';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDevelopmentReadiness } from '../api/developmentReadiness';

Object.assign(globalThis, { React });
const { LocaleEnhancementSettings } = await import('../components/LocaleEnhancementSettings');
const { DailyMemorySettings } = await import('../components/DailyMemorySettings');
const { FileReadCacheSettings } = await import('../components/FileReadCacheSettings');
const { WebBrowserSettings } = await import('../components/WebBrowserSettings');
const { ReasoningLanguageSettings } = await import('../components/ReasoningLanguageSettings');
const modal = readFileSync('src/components/Modals.tsx', 'utf8');

test('独立设置行和语言折叠标题有语义图标，图标不改变控件的无障碍名称', () => {
  const noop = () => {};
  const html = renderToStaticMarkup(<>
    <DailyMemorySettings workspacePath="D:/fixture" onSaved={noop} />
    <LocaleEnhancementSettings />
    <FileReadCacheSettings enabled={false} onChange={noop} onDirectoryChange={noop} onExecutionChange={noop} onFreshChange={noop} />
    <WebBrowserSettings />
    <ReasoningLanguageSettings />
  </>);
  assert.equal((html.match(/<span class="lbl [^"]+"><span class="cg-setting-glyph" aria-hidden="true"><svg/g) ?? []).length, 10);
  assert.equal((html.match(/<summary><span class="cg-setting-glyph" aria-hidden="true"><svg/g) ?? []).length, 3);
  assert.equal((html.match(/<\/small><svg[^>]+settings-disclosure-arrow[^>]*>.*?<\/svg><\/summary>/g) ?? []).length, 3);
  for (const name of ['单日记忆日期', '自动记录单日记忆', '思考摘要语言', '文件读取缓存', '目录执行缓存',
    '只读重复回灌', 'Git与索引执行缓存', '成果网页浏览器', '自动按供应商启用', '增强模式']) {
    assert.ok(html.includes('aria-label="' + name + '"'), name);
  }
  for (const label of ['后台任务桌面提醒', '账户登录浏览器', '默认项目文件夹', 'Agent 执行内存上限', '本地验证记忆', '任务执行轮次', '本地工具']) {
    assert.match(modal, new RegExp('<SettingLabel icon=\\{\\w+\\}>' + label + '</SettingLabel>'));
  }
  assert.match(modal, /<SettingRow title="命令隔离"/);
});

test('权限与诊断说明许愿沿用三种授权方式，保留显式规则', () => {
  for (const source of [modal, readFileSync('src/components/ExecutionPreferencesSettings.tsx', 'utf8')]) {
    assert.match(source, /许愿沿用当前授权方式/);
    assert.doesNotMatch(source, /放手去做[”]?和[“]?许愿模式/);
  }
  for (const mode of ['plan', 'autoedit', 'fullauto'] as const) {
    const report = checkDevelopmentReadiness({ mode, registeredTools: [], effectiveTools: [],
      isReadOnlyTool: () => true, providerConfigured: false });
    assert.match(report.approval.policy, /许愿沿用当前授权方式/);
    assert.match(report.approval.policy, mode === 'fullauto' ? /显式须确认和禁止规则仍有效/ : /按执行模式与权限策略审批/);
    assert.equal(report.execMode.writesAllowed, mode !== 'plan');
  }
});
