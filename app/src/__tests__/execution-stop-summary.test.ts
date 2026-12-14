import assert from 'node:assert/strict';
import test from 'node:test';
import { createExecutionStopSummary } from '../api/executionStopSummary';

const call = { name: 'read_file', arguments: { path: 'src/main.ts' } };
const markdown = '# 已有回复\n\n```ts\nconst ghost = "AI";\n```\n\n|项|值|\n|---|---|\n|测试|保留|';
test('拒绝、超时与Hook分开说明，保留正文Markdown与真实成功回执', () => {
  for (const reason of ['rejected', 'timeout', 'hook'] as const) {
    const state = createExecutionStopSummary();
    state.observe(call, { success: true }, '读取 src/main.ts');
    const text = state.render({ reason, operation: '执行测试' }, markdown);
    assert.ok(text.includes(markdown)); assert.match(text, /已确认成功 1 项/);
    assert.match(text, /读取 src\/main.ts/); assert.match(text, /不会自动撤销/);
    assert.match(text, reason === 'rejected' ? /你拒绝/ : reason === 'timeout' ? /超时/ : /权限规则/);
    if (reason !== 'rejected') assert.doesNotMatch(text, /你拒绝|按你的决定/);
  }
});
test('失败、非零退出、未完成、取消和计划更新不能算作成功交付', () => {
  const state = createExecutionStopSummary();
  for (const result of [{ success: false }, { success: true, result: { success: false } },
    { success: true, result: { incomplete: true } }, { success: true, result: { cancelled: true } },
    { success: true, result: { exit_code: 1 } }]) state.observe(call, result, '不能计入');
  state.observe({ ...call, name: 'update_plan' }, { success: true }, '更新计划');
  state.observe({ ...call, name: 'update_plan_step' }, { success: true }, '更新计划步骤');
  const text = state.render({ reason: 'timeout', operation: '待确认' }, '');
  assert.match(text, /尚无成功工具回执/); assert.doesNotMatch(text, /暂停前的回复|不能计入|更新计划/);
});
test('摘要有界且不把工具名称解析为Markdown，完整正文不截断', () => {
  const state = createExecutionStopSummary();
  for (let index = 0; index < 12; index++) state.observe(call, { success: true, result: { exit_code: 0 } }, '操作' + index + '`\n');
  const text = state.render({ reason: 'rejected', operation: '`\n' + 'x'.repeat(300) }, markdown.repeat(100));
  assert.match(text, /成功 12 项/); assert.match(text, /完整执行记录/);
  assert.doesNotMatch(text, /操作8|x{241}/); assert.ok(text.includes(markdown.repeat(100)));
  const other = createExecutionStopSummary();
  assert.match(other.render({ reason: 'hook', operation: '' }, ''), /尚无成功/);
});
