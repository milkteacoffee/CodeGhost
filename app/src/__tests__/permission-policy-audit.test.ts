import assert from 'node:assert/strict';
import test from 'node:test';

let exists = false;
let configuration = '{"version":1,"deny":["write_file"]}';
let bridgeFailure: Error | undefined;
const calls: string[] = [];
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: { path: string }) => {
  calls.push(command);
  assert.equal(args.path, '.codeghost/permissions.json');
  if (bridgeFailure) throw bridgeFailure;
  return { success: true, data: command === 'path_exists' ? exists : configuration };
} } } });
const { parsePermissionPolicy, evaluatePolicy, callShape, permissionPolicyFor, invalidatePermissionPolicy } = await import('../api/permissionPolicy');

test('命令数组参与禁止规则匹配，不能通过拆分cmd与args绕过', () => {
  const policy = parsePermissionPolicy('{"deny":["exec_command(command:git push*)"]}');
  assert.equal(evaluatePolicy(policy, callShape('exec_command', { cmd: 'git', args: ['push', '--force', 'origin', 'main'] })).decision, 'deny');
  assert.equal(evaluatePolicy(policy, callShape('exec_command', { cmd: 'git', args: ['status'] })).bucket, 'ask',
    '未匹配禁止命令时仍需确认，沿用当前 Shell 策略');
});

test('非法、截断及超量规则必须显式拒绝，不能丢弃用户的deny或ask', () => {
  for (const raw of [{ deny: ['delete_file('] }, { deny: [42] }, { ask: null }, { deny: ['write_file(path:)'] },
    { deny: ['write_file(path:'+'x'.repeat(241)+')'] }, { deny: Array(201).fill('delete_file') }]) {
    assert.throws(() => parsePermissionPolicy(JSON.stringify(raw)), /权限|规则|匹配/);
  }
});

test('策略读取与解析失败不能缓存为空策略，修正后可以重新读取', async () => {
  invalidatePermissionPolicy('D:/fixture'); exists = true; configuration = '{invalid';
  await assert.rejects(permissionPolicyFor('D:/fixture'));
  configuration = '{"deny":["delete_file"]}';
  assert.equal((await permissionPolicyFor('D:/fixture')).deny[0].tool, 'delete_file');
  bridgeFailure = new Error('fixture-read-denied');
  await assert.rejects(permissionPolicyFor('D:/fixture'), /fixture-read-denied/);
  bridgeFailure = undefined;
});

test('下一任务重新读取策略，当前快照保持不变，并发读取共享一次加载', async () => {
  invalidatePermissionPolicy('D:/fixture'); exists = true; configuration = '{"deny":["write_file"]}';
  const before = calls.length;
  const [first, same] = await Promise.all([permissionPolicyFor('D:/fixture'), permissionPolicyFor('D:/fixture')]);
  assert.equal(first, same); assert.equal(calls.length-before, 2);
  configuration = '{"deny":["exec_command"]}';
  assert.equal((await permissionPolicyFor('D:/fixture')).deny[0].tool, 'exec_command');
  assert.equal(first.deny[0].tool, 'write_file');
  exists = false; assert.equal((await permissionPolicyFor('D:/fixture')).deny.length, 0);
});
