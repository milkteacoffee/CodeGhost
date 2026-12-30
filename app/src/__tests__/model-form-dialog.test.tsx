import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { validateModelForm } from '../api/modelFormValidation';
import { FilePreviewNavigation } from '../components/FilePreviewNavigation';
import { VerificationSummary } from '../components/VerificationSummary';
import { ReviewFileWindow } from '../components/ReviewFileWindow';

test('模型基础表单接受自动值和K/M，拒绝重复、空ID、无效及越界预算', () => {
  const form = { model: 'example', context: '', output: '', existing: [] as string[] };
  assert.equal(validateModelForm(form), '');
  assert.equal(validateModelForm({ ...form, context: '1M', output: '128K' }), '');
  for (const patch of [{ model: '' }, { model: 'a\nb' }, { model: 'a'.repeat(257) }, { existing: ['example'] },
    { context: '-1' }, { context: '1.2' }, { output: 'nan' }, { output: '-10' }, { output: '9999999999999' },
    { context: '1000', output: '1001' }]) {
    assert.ok(validateModelForm({ ...form, ...patch }), JSON.stringify(patch));
  }
});

test('文件导航的首尾、未知文件和忙碌态不允许越界，单来源预览可独立使用', () => {
  const render = (path: string, busy = false) => renderToStaticMarkup(<FilePreviewNavigation path={path}
    navigation={{ items: [{ path: 'a.ts' }, { path: 'b.ts' }], busy, onSelect: () => {} }}><p>内容</p></FilePreviewNavigation>);
  assert.match(render('a.ts'), /aria-label="上一个文件"[^>]*disabled/);
  assert.match(render('b.ts'), /aria-label="下一个文件"[^>]*disabled/);
  for (const html of [render('missing.ts'), render('a.ts', true)]) {
    assert.match(html, /aria-label="上一个文件"[^>]*disabled/);
    assert.match(html, /aria-label="下一个文件"[^>]*disabled/);
  }
  assert.match(render('a.ts', true), /role="tab"[^>]*disabled/);
  const single = renderToStaticMarkup(<FilePreviewNavigation path="a.ts"><p>内容</p></FilePreviewNavigation>);
  assert.doesNotMatch(single, /切换预览文件|预览文件列表/);
  assert.match(single, /内容/);
});

test('结果摘要默认折叠，不挂载文件读取与执行明细；失败和受限续做仍可见', () => {
  const html = renderToStaticMarkup(<VerificationSummary conclusion="尚未验证 · 1 项操作未完成" severity="error"
    onPrepare={() => { throw new Error('不应自动重试'); }} reason="请先保留当前草稿">
    {() => { throw new Error('不应提前读取详情'); }}
  </VerificationSummary>);
  assert.match(html, /尚未验证.*1 项操作未完成/);
  assert.match(html, /准备继续处理/);
  assert.match(html, /disabled=""/);
  assert.doesNotMatch(html, /task-result-warning| open=""/);
});

test('独立审查预览缺少宿主时不意外创建弹层或文件读取', () => {
  assert.equal(renderToStaticMarkup(<ReviewFileWindow path="a.ts" baseline="任务修改前" onClose={() => {}}>
    <pre>内容</pre></ReviewFileWindow>), '');
});
