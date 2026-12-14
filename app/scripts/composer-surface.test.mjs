import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import postcss from 'postcss';
import { assertFlatComposer } from './workbench-visual-checks.mjs';

const sheet = postcss.parse(readFileSync(new URL('../src/styles/workbench-visual.css', import.meta.url), 'utf8'));
const rules = [];
sheet.walkRules(rule => rules.push(rule));
const declaration = (selector, property) => rules.find(rule => rule.selector === selector)?.nodes
  .find(node => node.type === 'decl' && node.prop === property)?.value;
const flat = { borders: ['0px', '0px', '0px', '0px'], outline: 'none', shadow: 'none',
  background: 'rgba(0, 0, 0, 0)', frameBorder: '1px' };

test('任务输入区域明确透明无框，焦点覆盖在全局规则之后且不影响其他控件', () => {
  const selector = '#app .composer-box #chatInput';
  assert.equal(declaration(selector, 'border'), '0');
  assert.equal(declaration(selector, 'background'), 'transparent');
  assert.equal(declaration(selector, 'box-shadow'), 'none');
  assert.equal(declaration(selector + ':focus-visible', 'outline'), 'none');
  const globalFocus = rules.findIndex(rule => rule.selector.startsWith('#app :is(')
    && rule.selector.endsWith(':focus-visible'));
  const inputFocus = rules.findIndex(rule => rule.selector === selector + ':focus-visible');
  assert.ok(globalFocus >= 0 && inputFocus > globalFocus);
  assert.equal(rules[globalFocus].nodes.find(node => node.prop === 'outline')?.value, '2px solid var(--accent)');
});

test('首次与已有会话只用外层细边框反馈焦点，不再叠加光圈和首屏内框', () => {
  const first = '#app .chat--first-conversation #chatInput';
  assert.equal(declaration(first, 'border'), undefined);
  assert.equal(declaration(first, 'background'), undefined);
  for (const selector of ['#app .composer-box:focus-within',
    '#app .chat--first-conversation .composer-box:focus-within']) {
    assert.ok(declaration(selector, 'border-color').includes('var(--accent)'));
    assert.equal(declaration(selector, 'box-shadow'), undefined);
  }
});

test('高对比度在外层保留系统焦点提示，不恢复内部框', () => {
  const focus = rules.find(rule => rule.selector === '#app .composer-box:focus-within'
    && rule.parent.type === 'atrule' && rule.parent.params === '(forced-colors: active)');
  assert.equal(focus.nodes.find(node => node.prop === 'outline')?.value, '2px solid Highlight');
});

test('透明度和桌面125%像素取整不造成无框断言误报', () => {
  assertFlatComposer(flat);
  assertFlatComposer({ ...flat, background: 'rgba(255, 255, 255, 0)', frameBorder: '0.8px' });
});

for (const [name, change] of [
  ['内部边框', { borders: ['1px', '0px', '0px', '0px'] }],
  ['内部焦点框', { outline: 'solid' }],
  ['内部光圈', { shadow: 'rgb(0, 0, 0) 0px 0px 0px 2px' }],
  ['不透明背景', { background: 'rgb(0, 0, 0)' }],
  ['外框缺失', { frameBorder: '0px' }],
]) {
  test(name + '必须被回归检查拒绝', () => {
    assert.throws(() => assertFlatComposer({ ...flat, ...change }), assert.AssertionError);
  });
}
