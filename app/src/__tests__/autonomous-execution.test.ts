import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autonomousExecutionInstructions, createAutonomousExecutionGuard } from '../api/autonomousExecution';
import type { ToolCall, ToolResult } from '../api/tools';

const options = { policy: 'fullauto' as const, readOnly: false, canExecute: true, request: '运行项目测试并提交已授权的改动' };
const command: ToolCall = { name: 'exec_command', arguments: { cmd: 'npm', args: ['run', 'test:unit'] } };
const success: ToolResult = { success: true, result: { success: true, exit_code: 0 } };
const handoff = '请你在项目目录运行 npm run test:unit，然后提交并推送。';

test('自主合同只进入 fullauto 可写执行阶段，且不扩大权限', () => {
  assert.match(autonomousExecutionInstructions('fullauto', false), /放手去做/);
  assert.match(autonomousExecutionInstructions('fullauto', false), /用户明确授权|标准工具|不得提权/);
  assert.equal(autonomousExecutionInstructions('fullauto', true), '');
  assert.equal(autonomousExecutionInstructions('plan', false), '');
  assert.equal(autonomousExecutionInstructions('autoedit', false), '');
});

for (const text of [handoff, '需要你自行执行 npm run lint。', '你必须手动推送。', '交给用户运行剩余测试。',
  '这些命令需要手动执行。', 'Please run npm test in your terminal.', 'You must execute npm test.', 'Run npm test yourself.']) {
  test('明确交回必要命令时有界纠偏：' + text, () => {
    const guard = createAutonomousExecutionGuard(options);
    assert.equal(guard.incomplete(text), true);
    assert.match(guard.recoveryPrompt(text) || '', /autonomous_execution_required/);
    assert.ok(guard.recoveryPrompt(text));
    assert.equal(guard.recoveryPrompt(text), undefined);
    assert.equal(guard.incomplete(text), true);
  });
}

for (const text of ['已运行测试并验证通过。', '不需要你执行 npm test。', '无需用户手动提交。',
  '可选：请你运行 npm test 进一步了解。', '建议你执行 npm test。', '你可以运行 npm test。',
  'If you want, please run npm test.', 'You can run npm test.', "You do not need to execute npm test.",
  '> 请你运行 npm test。', '\x60\x60\x60sh\nplease run npm test\n\x60\x60\x60']) {
  test('正常结果、可选建议、否定句或示例不触发：' + text, () => {
    const guard = createAutonomousExecutionGuard(options);
    assert.equal(guard.incomplete(text), false);
    assert.equal(guard.recoveryPrompt(text), undefined);
  });
}

test('解释任务、无执行能力和非自主模式不强制代跑', () => {
  for (const override of [{ policy: 'autoedit' as const }, { policy: 'plan' as const }, { readOnly: true }, { canExecute: false },
    { request: '解释如何运行项目测试，不要修改文件' }]) {
    const guard = createAutonomousExecutionGuard({ ...options, ...override });
    guard.observe(command, success);
    assert.equal(guard.incomplete(handoff), false);
    assert.equal(guard.recoveryPrompt(handoff), undefined);
  }
});

test('已有执行证据或批准的未完任务才触发非显式命令请求', () => {
  const guard = createAutonomousExecutionGuard({ ...options, request: '继续处理' });
  guard.observe({ name: 'read_file', arguments: { path: 'package.json' } }, { success: true });
  assert.equal(guard.incomplete(handoff), false);
  assert.equal(guard.incomplete(handoff, true), true);
  guard.observe(command, success);
  assert.equal(guard.incomplete(handoff), true);
});

test('当前真实权限、取消和缺环境不会被自主纠偏重放', () => {
  for (const failure of [{ success: false, error: 'Permission denied EPERM' }, { success: false, error: 'command not found' },
    { success: false, result: { cancelled: true } }, { success: true, result: { success: false, cancelled: true } }]) {
    const guard = createAutonomousExecutionGuard(options);
    guard.observe(command, failure);
    guard.observe({ ...command, arguments: { cmd: 'git', args: ['status'] } }, success);
    assert.equal(guard.recoveryPrompt(handoff), undefined);
    assert.equal(guard.incomplete(handoff), true);
    guard.observe(command, success);
    assert.ok(guard.recoveryPrompt(handoff), '同一操作的实际成功才解除该阻碍');
  }
});

test('不存在的读取路径不等于执行环境受限，真实读取拒绝仍生效', () => {
  const read: ToolCall = { name: 'read_file', arguments: { path: 'missing.txt' } };
  const guard = createAutonomousExecutionGuard(options);
  guard.observe(read, { success: false, error: 'file not found' });
  assert.ok(guard.recoveryPrompt(handoff));
  guard.observe(read, { success: false, error: '未授权读取此路径' });
  assert.equal(guard.recoveryPrompt(handoff), undefined);
});

test('普通非权限失败仍交给既有修复流程，成功后不要求重复执行', () => {
  const guard = createAutonomousExecutionGuard(options);
  guard.observe(command, { success: false, result: { success: false, exit_code: 1 }, error: 'assertion failed' });
  assert.ok(guard.recoveryPrompt(handoff));
  guard.observe(command, success);
  assert.equal(guard.recoveryPrompt('项目检查已经实际通过。'), undefined);
  const inactive = createAutonomousExecutionGuard({ ...options, canExecute: false });
  inactive.observe(command, { success: false, error: 'EPERM' });
  assert.equal(inactive.recoveryPrompt(handoff, true), undefined);
});
