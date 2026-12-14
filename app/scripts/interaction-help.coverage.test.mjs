import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { interactionHelpCoverage } from './interaction-help.coverage.mjs';

function fixture(text, coverage = interactionHelpCoverage(), filename = '/isolated/UsageReservationsPanel.tsx') {
  const transformed = coverage.plugin.transform(text, filename);
  const javascript = ts.transpileModule(transformed.code, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const probe = { counts: {}, hit(id) { this.counts[id] = (this.counts[id] || 0) + 1; },
    value(id, value) { this.hit(id); return value; }, branch(id, value) { this.hit(id + (value ? ':true' : ':false')); return value; } };
  const exports = {};
  const context = vm.createContext({ exports, __helpCoverage: probe, require(name) {
    assert.equal(name, 'react/jsx-runtime');
    return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
  } });
  vm.runInContext(javascript, context, { timeout: 1000 });
  return { coverage, probe, exports };
}

test('非目标文件不插桩，空范围不冒充已有覆盖', () => {
  const coverage = interactionHelpCoverage();
  assert.equal(coverage.plugin.transform('export const value = 1;', '/isolated/Tooltip.tsx'), undefined);
  for (const metric of Object.values(coverage.report().metrics)) assert.equal(metric.total, 0);
});

test('完整提示子树逐项覆盖，嵌套短路使用不同身份且保持返回值', () => {
  const input = fixture('const Tooltip = () => null; export function Panel(busy, amount, reference) { return <Tooltip label={busy ? "busy" : "ready"}><button disabled={busy || !amount || !reference} onClick={() => ({ result: 7 })}>{busy ? "wait" : "run"}</button></Tooltip>; }');
  const cases = [[false, '', ''], [false, '1', ''], [false, '1', 'ref'], [true, '1', 'ref']];
  for (const [busy, amount, reference] of cases) {
    const tree = input.exports.Panel(busy, amount, reference);
    assert.equal(tree.props.label, busy ? 'busy' : 'ready');
    assert.equal(tree.props.children.props.disabled, busy || !amount || !reference);
    assert.equal(tree.props.children.props.onClick().result, 7);
  }
  input.coverage.collect(input.probe.counts);
  const report = input.coverage.report();
  assert.equal(report.metrics.branch.total, 8);
  assert.equal(report.metrics.function.total, 1);
  assert.equal(report.metrics.statement.total, 1);
  for (const metric of Object.values(report.metrics)) { assert.equal(metric.percent, 100); assert.deepEqual(metric.missing, []); }
  assert.equal(new Set(report.inventory.map(entry => entry.id)).size, report.inventory.length);
});

test('不执行动作不计函数通过，未走分支和缺失行保留', () => {
  const input = fixture('const Tooltip = () => null; export function Panel(busy) {\n return <Tooltip label="name">\n <button onClick={() => { return 9; }}>{busy ? "wait" : "run"}</button>\n </Tooltip>; }');
  input.exports.Panel(false);
  input.coverage.collect(input.probe.counts);
  const first = input.coverage.report();
  assert.equal(first.metrics.function.covered, 0);
  assert.equal(first.metrics.branch.covered, 1);
  assert.equal(first.metrics.branch.total, 2);
  assert.ok(first.metrics.function.missing.length > 0);
  const tree = input.exports.Panel(true);
  assert.equal(tree.props.children.props.onClick(), 9);
  input.coverage.collect(input.probe.counts);
  assert.equal(input.coverage.report().metrics.function.percent, 100);
  assert.equal(input.coverage.report().metrics.branch.percent, 100);
});

test('原表达式副作用只执行一次，其他JSX不进入提示范围', () => {
  const input = fixture('const Tooltip = () => null; let count = 0; export const countValue = () => count; export function Panel() { return <div title={true ? "outside" : "outside"}><Tooltip label={String(++count)}><button onClick={() => ++count}>run</button></Tooltip></div>; }');
  const tree = input.exports.Panel();
  assert.equal(tree.props.children.props.label, '1');
  assert.equal(input.exports.countValue(), 1);
  assert.equal(tree.props.children.props.children.props.onClick(), 2);
  assert.equal(input.exports.countValue(), 2);
  input.coverage.collect(input.probe.counts);
  assert.equal(input.coverage.report().metrics.branch.total, 0);
  assert.equal(input.coverage.report().metrics.function.total, 1);
});

test('逐组件保留未执行模块与源码散列，不用聚合覆盖掩盖缺口', () => {
  const coverage = interactionHelpCoverage();
  const text = 'const Tooltip = () => null; export function Panel() { return <Tooltip label="name"><button onClick={() => 3}>run</button></Tooltip>; }';
  const first = fixture(text, coverage, '/isolated/LanguageSupportSettings.tsx');
  fixture(text, coverage, '/isolated/UsageReservationsPanel.tsx');
  assert.equal(first.exports.Panel().props.children.props.onClick(), 3);
  coverage.collect(first.probe.counts);
  const report = coverage.report();
  const language = report.modules['/isolated/LanguageSupportSettings.tsx'];
  const usage = report.modules['/isolated/UsageReservationsPanel.tsx'];
  assert.match(language.sha256, /^[a-f0-9]{64}$/);
  assert.equal(language.sha256, usage.sha256);
  assert.equal(language.metrics.function.percent, 100);
  assert.equal(usage.metrics.function.percent, 0);
  assert.equal(usage.metrics.function.missing.length, 1);
  assert.equal(report.metrics.function.percent, 50);
});
