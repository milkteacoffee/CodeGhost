import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { indexBelongsToWorkspace, loadProjectLanguageReport, projectLanguageSummary } from '../api/languageSupport';
import { codePrecisionSummary } from '../api/codePrecision';
import type { IndexStatus } from '../api/indexer';
import type { ProjectCheckReport } from '../api/verification';
import { createActivityStore } from '../api/agentActivity';
import { restoreActivity } from '../api/activityPersistence';
import { formatReferenceForContext } from '../lib/references';

Object.assign(globalThis, { React });
const hook = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { LanguageSupportSettings, LanguageSupportReport, ProjectChecks } = await import('../components/LanguageSupportSettings');
hook.deregister();
const workspacePath = 'D:/projects/sample';
const index: IndexStatus = { workspace_path: 'D:\\PROJECTS\\sample', files: 4, symbols: 5, changed_files: 1, last_updated_ms: 1, skipped_files: 2,
  languages: [
    { language: 'Java', support: 'exact', files: 1, symbols: 3, heuristic_files: 1, limited_files: 0 },
    { language: 'Lua', support: 'heuristic', files: 1, symbols: 1, heuristic_files: 1, limited_files: 0 },
    { language: 'Vue', support: 'exact', files: 1, symbols: 1, heuristic_files: 0, limited_files: 1 },
    { language: 'JSON', support: 'text', files: 1, symbols: 0, heuristic_files: 1, limited_files: 0 },
  ], warnings: ['仅索引文本'] };
const checks: ProjectCheckReport = { checks: [{ label: 'Java 测试', cmd: 'javac', args: ['two words.java'], source: 'project manifest' }],
  unavailable: [{ check: { label: '.NET test', cmd: 'dotnet', args: ['test'], source: 'project.csproj' }, reason: 'SDK 缺失', requirement: '.NET SDK' }] };

test('项目身份兼容Windows分隔符与大小写但拒绝其他项目', () => {
  assert.equal(indexBelongsToWorkspace(index, workspacePath), true);
  assert.equal(indexBelongsToWorkspace(index, workspacePath + '-other'), false);
  assert.equal(indexBelongsToWorkspace(index, ''), false);
  assert.equal(indexBelongsToWorkspace({ ...index, workspace_path: '/code/Sample' }, '/code/sample'), false);
});
test('项目摘要不把纯配置当语言或缺字段当成功', () => {
  assert.equal(projectLanguageSummary(index, workspacePath), '项目语言：Java + Lua + Vue');
  assert.match(projectLanguageSummary(index, 'D:/other'), /尚未完成/);
  assert.match(projectLanguageSummary({ ...index, languages: undefined }, workspacePath), /未提供语言统计/);
  assert.match(projectLanguageSummary({ ...index, languages: [] }, workspacePath), /尚未索引/);
});
test('统计与验证发现绑定相同工作区且不执行命令', async () => {
  const calls: unknown[] = [];
  const report = await loadProjectLanguageReport(workspacePath, { index: async path => { calls.push(path); return index; }, checks: async (files, path) => { calls.push([files, path]); return checks; } });
  assert.deepEqual(calls, [workspacePath, [[], workspacePath]]);
  assert.equal(report.index, index); assert.equal(report.checks, checks);
});
test('索引失败仍可显示验证发现且不吞掉失败', async () => {
  const report = await loadProjectLanguageReport(workspacePath, { index: async () => { throw Error('索引失败'); }, checks: async () => checks });
  assert.equal(report.index, null); assert.equal(report.checks, checks); assert.match(report.indexError!, /索引失败/);
});
test('验证发现失败仍可显示统计', async () => {
  const report = await loadProjectLanguageReport(workspacePath, { index: async () => index, checks: async () => { throw Error('发现失败'); } });
  assert.equal(report.index, index); assert.equal(report.checks, null); assert.match(report.checksError!, /发现失败/);
});
test('错误工作区索引不得与当前验证结果混合', async () => {
  const report = await loadProjectLanguageReport('D:/other', { index: async () => index, checks: async () => checks });
  assert.equal(report.index, null); assert.match(report.indexError!, /其他项目/);
});
test('空工作区不得探测默认项目', async () => {
  let called = false;
  await assert.rejects(loadProjectLanguageReport(' ', { index: async () => { called = true; return index; }, checks: async () => checks }), /选择/);
  assert.equal(called, false);
});
test('设置渲染支持级别、真实计数、降级、Vue边界与缺环境', () => {
  const html = renderToStaticMarkup(<LanguageSupportReport report={{ workspacePath, index, checks }} />);
  for (const text of ['精确语法', '启发式 · 需核对', '仅全文检索', '1 个文件含启发式降级', 'Vue 仅解析 script', '跳过 2 项', 'SDK 缺失', '仅索引文本']) assert.ok(html.includes(text), text);
  assert.match(html, /data-support="heuristic"/);
  assert.match(html, /two words.java/);
});
test('无项目设置禁用刷新，未承诺任意语言语义与跨语言引用', () => {
  const html = renderToStaticMarkup(<LanguageSupportSettings workspacePath="" />);
  assert.match(html, /disabled=""/); assert.match(html, /跨语言引用不追踪/); assert.match(html, /精确语法不等于语义理解/);
});
test('空验证与发现失败不伪装验证通过', () => {
  assert.match(renderToStaticMarkup(<ProjectChecks report={{ checks: [], unavailable: [] }} />), /不代表项目已验证通过/);
  assert.match(renderToStaticMarkup(<ProjectChecks report={null} error="failed" />), /role="alert"/);
});
test('符号结果按项统计精度、未知与省略，不泄露代码正文', () => {
  const summary = codePrecisionSummary('search_symbols', { items: [{ precision: 'exact' }, { precision: 'heuristic', source: 'private-code' }, {}], omitted: 4 });
  assert.equal(summary, '精确语法 1 项 · 启发式（需核对） 1 项 · 精度未知 1 项；另省略 4 项');
  assert.ok(!summary!.includes('private-code'));
});
test('语义语法文本引用不混同，异常结构保留未知', () => {
  assert.equal(codePrecisionSummary('find_references', [{ confidence: 'semantic' }, { confidence: 'syntactic' }, { confidence: 'textual' }]), '语义 1 项 · 语法 1 项 · 文本匹配（需核对） 1 项');
  assert.match(codePrecisionSummary('search_symbols', null)!, /未知/);
  assert.match(codePrecisionSummary('search_symbols', [])!, /不代表/);
  assert.equal(codePrecisionSummary('read_file', { precision: 'heuristic' }), undefined);
});
test('检索精度贯穿实际活动记录与重启恢复，失败不伪装命中', () => {
  const store = createActivityStore();
  const run = store.begin('language-precision', workspacePath);
  const tool = { name: 'search_symbols', arguments: { query: 'run' } };
  run.toolStarted(tool);
  run.toolFinished(tool, { success: true, result: { items: [{ precision: 'heuristic' }], omitted: 3 } });
  const entry = store.get('language-precision')!.entries.find(item => item.tool === 'search_symbols')!;
  assert.match(entry.summary!, /启发式（需核对） 1 项；另省略 3 项/);
  run.finish('done', '记录结束');
  assert.equal(restoreActivity(store.get('language-precision'))!.entries.find(item => item.tool === 'search_symbols')!.summary, entry.summary);
  const failure = store.begin('language-failure', workspacePath);
  failure.toolStarted(tool); failure.toolFinished(tool, { success: false, result: { items: [{ precision: 'exact' }] } });
  assert.match(store.get('language-failure')!.entries.find(item => item.tool === 'search_symbols')!.summary!, /操作失败/);
});
test('引用上下文保留启发式与未知精度，不把名称当语义定义', () => {
  const symbol = { name: 'run', kind: 'function', relative_path: 'script.lua', line: 1, signature: 'function run() end' };
  const context = formatReferenceForContext({ type: 'symbol', raw: '#run', symbol: 'run', symbols: [{ ...symbol, precision: 'heuristic' }, symbol] });
  assert.match(context, /启发式，需核对/); assert.match(context, /精度未知，需核对/);
});
test('验证命令中的项目文本按纯文本显示，不能注入HTML', () => {
  const html = renderToStaticMarkup(<ProjectChecks report={{ checks: [{ label: '<script>alert(1)</script>', cmd: 'node', args: ['<img src=x>'], source: '<b>manifest</b>' }], unavailable: [] }} />);
  assert.ok(!html.includes('<script>')); assert.ok(!html.includes('<img src=x>')); assert.match(html, /&lt;script&gt;/);
});
