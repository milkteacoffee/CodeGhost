import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gitPush, type GitResult } from '../api/git';
import { describeGitPushFailure } from '../api/gitPushDiagnostics';
import { getStopUnconfirmed, type GitStopFailure } from '../api/executionFailure';

let response: GitResult<unknown> = { success: true, data: '' };
const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown>) => {
  calls.push({ command, args });
  return response;
} } } });

test('成功推送的空stdout不是失败，并明确未单独复核远端', async () => {
  response = { success: true, data: '' };
  assert.match(await gitPush('D:/fixture', 'D:/fixture'), /已报告推送成功.*未额外复核远端/);
  response = { success: true, data: 'Everything up-to-date\n' };
  assert.equal(await gitPush('.'), 'Everything up-to-date');
});

test('失败状态不能因为有输出而误报成功，错误保留实际原因', async () => {
  response = { success: false, data: 'not success', error: 'remote: pre-receive hook declined' };
  const before = calls.length;
  await assert.rejects(gitPush('.'), /pre-receive hook declined.*\n远端拒绝更新/);
  assert.equal(calls.length, before + 1);
});

test('成功但数据形状无效不能猜测执行成功', async () => {
  for (const data of [undefined, null, 42, {}]) {
    response = { success: true, data };
    await assert.rejects(gitPush('.'), /响应无效/);
  }
});

test('诊断区分认证、网络、权限、远端拒绝与缺少目标，且不要求关闭保护', () => {
  for (const [raw, expected] of [
    ['fatal: Authentication failed', /远端鉴权失败/],
    ['Permission denied (publickey)', /远端鉴权失败/],
    ['fatal: could not resolve host: fixture.invalid', /网络或 TLS/],
    ['fatal: SSL certificate problem', /网络或 TLS/],
    ['命令沙箱不可用，已拒绝执行：Access denied', /执行环境或文件权限拒绝/],
    [' ! [rejected] main -> main (non-fast-forward)', /远端拒绝更新/],
    ['fatal: current branch main has no upstream branch', /尚未配置推送目标/],
    ['unknown failure', /推送未确认成功/],
  ] as const) assert.match(describeGitPushFailure(raw), expected);
  assert.match(describeGitPushFailure(), /未返回推送错误详情/);
});

test('远端URL凭据不进入返回诊断', () => {
  const result = describeGitPushFailure("unable to access 'https://synthetic-user:synthetic-token@fixture.invalid/repo'");
  assert.ok(!result.includes('synthetic-token'));
  assert.ok(!result.includes('synthetic-user'));
  assert.match(result, /redacted/);
});

test('成功推送的远端回执同样隐藏URL凭据', async () => {
  response = { success: true, data: 'To https://synthetic-token@fixture.invalid/repo\nmain -> main' };
  const message = await gitPush('.');
  assert.ok(!message.includes('synthetic-token'));
  assert.match(message, /main -> main/);
});

test('原生停止未确认事实保持，不能自动重试或清为普通错误', async () => {
  const failure: GitStopFailure = { kind: 'git_stop_unconfirmed', operation: '推送', cleanup_timeout_ms: 200,
    process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: '' };
  response = { success: false, error: 'synthetic stop', stop_failure: failure };
  const before = calls.length;
  await assert.rejects(gitPush('.'), error => { assert.deepEqual(getStopUnconfirmed(error), failure); return true; });
  assert.equal(calls.length, before + 1);
});

test('取消前不启动Git，正常调用只携带授权工作区与操作ID', async () => {
  const controller = new AbortController();
  controller.abort();
  const before = calls.length;
  await assert.rejects(gitPush('.', 'D:/fixture', controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, before);
  response = { success: true, data: 'accepted' };
  assert.equal(await gitPush('.', 'D:/fixture', new AbortController().signal), 'accepted');
  assert.equal(calls.at(-1)?.command, 'git_push');
  assert.equal(calls.at(-1)?.args.workspacePath, 'D:/fixture');
  assert.match(String(calls.at(-1)?.args.__codeghostOperationId), /^native-operation-/);
});
