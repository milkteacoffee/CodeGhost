import assert from 'node:assert/strict';
import './ssr-css-loader';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VersionHistory, VERSION_HISTORY_PAGE_SIZE } from '../components/VersionHistory';
import { ComposerFrame } from '../components/ComposerFrame';
import { initialState, useAppDispatch, useAppSelector, useAppState } from '../store/store';

const { ComposerExecutionControl, ComposerModelControl } = await import('../components/ComposerControls');

test('版本历史空集与不足一页明确显示总量，不产生越界页码', () => {
  const empty = renderToStaticMarkup(createElement(VersionHistory, { entries: [] }));
  assert.match(empty, /共 0 条，本页 0–0 条/);
  assert.ok(empty.includes('第 1/1 页'));
  assert.equal((empty.match(/disabled=""/g) ?? []).length, 4);
  const entry = { version: 'v1', date: '2026-11-03', commit: 'fixture', category: '测试', title: '完整历史' };
  const single = renderToStaticMarkup(createElement(VersionHistory, { entries: [entry] }));
  assert.match(single, /class="latest"/);
  assert.match(single, /完整历史/);
  assert.equal((single.match(/<li /g) ?? []).length, 1);
  const longer = renderToStaticMarkup(createElement(VersionHistory, { entries: Array.from({ length: 23 }, (_, index) =>
    ({ ...entry, version: 'v' + index, commit: String(index) })) }));
  assert.equal((longer.match(/<li /g) ?? []).length, VERSION_HISTORY_PAGE_SIZE);
  assert.match(longer, /共 23 条，本页 1–20 条/);
  assert.ok(longer.includes('第 1/2 页'));
});

test('选择性订阅空字段和默认上下文保持既有读取与无操作分发合同', () => {
  function Probe() {
    assert.deepEqual(useAppState([]), {});
    assert.equal(useAppState(), initialState);
    assert.equal(useAppSelector(state => state.model), initialState.model);
    useAppDispatch()({ type: 'TOAST', payload: '默认上下文无副作用' });
    return createElement('span', null, '可读取');
  }
  assert.equal(renderToStaticMarkup(createElement(Probe)), '<span>可读取</span>');
  assert.equal(initialState.toast, null);
});

for (const archived of [false, true]) {
  test(`输入区${archived ? '归档' : '普通'}状态直接提供模式和模型，不生成重复任务设置入口`, () => {
    const markup = renderToStaticMarkup(createElement(ComposerFrame, { archived, children: [
      createElement(ComposerExecutionControl, { key: 'execution' }),
      createElement(ComposerModelControl, { key: 'model', selection: { providerId: '', model: '' }, label: '选择模型' }),
    ] }));
    const classes = markup.match(/^<div class="([^"]+)"/)?.[1].split(/\s+/) ?? [];
    assert.ok(classes.includes('composer'));
    assert.equal(classes.includes('is-archived'), archived);
    assert.doesNotMatch(markup, /data-options-open|composer-options-toggle|aria-label="任务设置"/);
    assert.equal((markup.match(/aria-label="执行方式：/g) ?? []).length, 1);
    assert.equal((markup.match(/aria-label="模型：选择模型"/g) ?? []).length, 1);
  });
}
