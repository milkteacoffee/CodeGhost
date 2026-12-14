import assert from 'node:assert/strict';
import test from 'node:test';
import { callShape, evaluatePolicy, parsePermissionPolicy } from '../api/permissionPolicy';

test('带路径分隔符的完整命令在全部参数别名中仍命中显式禁止规则', () => {
  const policy = parsePermissionPolicy(JSON.stringify({ deny: ['exec_command(command:rm -rf*)'] }));
  for (const key of ['command', 'cmd', 'script', 'input']) {
    const shape = callShape('exec_command', { [key]: 'rm -rf /', args: [] });
    assert.equal(shape.command, 'rm -rf /');
    assert.equal(evaluatePolicy(policy, shape).decision, 'deny');
  }
  assert.equal(callShape('exec_command', undefined).command, undefined);
  assert.equal(callShape('read_file', { path: 'src/main.ts' }).command, undefined);
  assert.equal(evaluatePolicy(policy, callShape('exec_command', { cmd: 'rm', args: ['-rf', '/'], command: 'echo harmless' })).decision, 'deny');
});
test('独立程序路径保留引号与参数边界，普通命令不被改写成路径', () => {
  for (const cmd of ['C:/Program Files/node.exe', 'C:\\Program Files\\node.exe', './my tools/run', '../my tools/run', '/opt/my tools/run']) {
    assert.equal(callShape('exec_command', { cmd, args: ['--test', 1, 'fixture.cjs'] }).command, '"' + cmd + '" --test fixture.cjs');
  }
  assert.equal(callShape('exec_command', { cmd: 'node', args: ['--test'] }).command, 'node --test');
  assert.equal(callShape('exec_command', { command: 'echo hello/world', args: [] }).command, 'echo hello/world');
});
