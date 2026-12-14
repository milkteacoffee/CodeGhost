import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gitRemoteOperation, type GitResult } from '../api/git';
import { executeTool, isHighRiskTool } from '../api/tools';

let reply: GitResult<string> = { success: true, data: 'downloaded' };
let pending: (() => void) | undefined;
const calls: Array<{ command: string; args: Record<string, any> }> = [];
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, any>) => {
  calls.push({ command, args });
  if (command === 'cancel_command') { pending?.(); return; }
  if (pending) { await new Promise<void>(resolve => { pending = resolve; }); }
  return reply;
} } } });

test('下载传递工作目录与执行授权，错误和成功回执都隐藏URL凭据', async () => {
  await gitRemoteOperation('git_clone', { repoPath: 'new', url: 'https://fixture.invalid/r', workspacePath: 'D:/fixture' }, undefined, 'plan');
  assert.equal(calls.at(-1)?.args.executionMode, 'plan');
  assert.equal(calls.at(-1)?.args.request.workspacePath, 'D:/fixture');
  reply = { success: false, error: 'fatal https://user:synthetic@fixture.invalid/r' };
  await assert.rejects(gitRemoteOperation('git_pull', { repoPath: '.' }), error => !String(error).includes('synthetic'));
  reply = { success: true, data: 'https://user:synthetic@fixture.invalid/r' };
  assert.ok(!(await gitRemoteOperation('git_pull', { repoPath: '.' })).includes('synthetic'));
});

test('停止前不启动，运行中使用同一个commandId停止且不重试', async () => {
  const early = new AbortController(); early.abort(); const before = calls.length;
  await assert.rejects(gitRemoteOperation('git_pull', { repoPath: '.' }, early.signal), { name: 'AbortError' });
  assert.equal(calls.length, before);
  reply = { success: false, error: '命令已停止' }; pending = () => undefined;
  const controller = new AbortController(); const running = gitRemoteOperation('git_pull', { repoPath: '.' }, controller.signal);
  const id = calls.at(-1)?.args.commandId; controller.abort();
  await assert.rejects(running, /停止/); pending = undefined;
  assert.equal(calls.at(-1)?.command, 'cancel_command'); assert.equal(calls.at(-1)?.args.commandId, id);
});

test('Agent将clone和pull当作写操作，非法参数在启动前拒绝', async () => {
  for (const name of ['git_clone', 'git_pull']) { assert.equal(isHighRiskTool(name), true); }
  for (const args of [{}, { url: 1, repo_path: 'new' }, { url: 'https://host/r', repo_path: '' }, { url: 'https://host/r', repo_path: 'new', timeout_secs: 0 }]) {
    const before = calls.filter(item => item.command === 'git_clone').length;
    assert.equal((await executeTool({ name: 'git_clone', arguments: args } as any, { workspacePath: 'D:/fixture' })).success, false);
    assert.equal(calls.filter(item => item.command === 'git_clone').length, before);
  }
});

test('无效响应和拒绝不会误报下载成功，合法Agent参数沿用宿主授权', async () => {
  for (const invalid of [null, {}, { success: true }, { success: true, data: 1 }]) {
    reply = invalid as never;
    await assert.rejects(gitRemoteOperation('git_pull', { repoPath: '.' }), /响应无效/);
  }
  reply = { success: true, data: '' };
  assert.equal(await gitRemoteOperation('git_pull', { repoPath: '.' }), 'Git 操作已完成');
  assert.equal((await executeTool({ name: 'git_clone', arguments: { url: 'https://fixture.invalid/r', repo_path: 'new' } } as any,
    { workspacePath: 'D:/fixture', executionMode: 'plan' })).success, true);
  assert.equal(calls.at(-1)?.args.executionMode, 'plan');
  assert.equal((await executeTool({ name: 'git_pull', arguments: {} } as any, { workspacePath: 'D:/fixture' })).success, true);
  for (const args of [{ repo_path: 1 }, { timeout_secs: 601 }, { timeout_secs: 1.2 }]) {
    assert.equal((await executeTool({ name: 'git_pull', arguments: args } as any, { workspacePath: 'D:/fixture' })).success, false);
  }
});
