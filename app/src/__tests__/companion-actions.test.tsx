import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I } from '../components/Icons';

const icon = (name: string) => renderToStaticMarkup(createElement(I, { name }));
const geometry = (name: string) => icon(name).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');

test('精灵操作引用的图形存在且不同操作不共用几何', () => {
  const actions = ['i-desktop', 'i-move', 'i-window-float', 'i-panel-right', 'i-chev-r', 'i-user', 'i-chev-d', 'i-plus'];
  const shapes = actions.map(id => {
    const shape = geometry(id);
    assert.match(shape, /<(?:rect|path|circle|line|polyline)\b/, '缺少图形：' + id);
    return shape.replace(/\s/g, '');
  });
  assert.equal(new Set(shapes).size, actions.length);
});

test('桌面显示器、窗口弹出与侧栏停靠具备不同轮廓线索', () => {
  assert.match(icon('i-desktop'), /lucide-monitor/);
  assert.match(icon('i-window-float'), /lucide-app-window/);
  assert.match(icon('i-panel-right'), /lucide-panel-right/);
});

test('图标渲染保留尺寸和隐藏语义，不代替按钮可见名称', () => {
  assert.match(renderToStaticMarkup(createElement(I, { name: 'i-desktop', size: 14 })), /width="14" height="14"/);
  assert.match(renderToStaticMarkup(createElement(I, { name: 'i-window-float' })), /aria-hidden="true"/);
  assert.match(renderToStaticMarkup(createElement(I, { name: 'i-panel-right', className: 'fixture', size: 20 })), /width:20px;height:20px/);
  const classes = /class="([^"]+)"/.exec(renderToStaticMarkup(createElement(I, { name: 'i-move', className: 'fixture' })))![1].split(' ');
  assert.ok(classes.includes('ic') && classes.includes('fixture'));
});
