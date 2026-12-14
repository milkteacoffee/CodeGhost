import assert from 'node:assert/strict';
import { executeTool } from '../api/tools';

const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  calls.push({ command, args });
  if (command === 'exec_command') return { success: true, stdout: '', stderr: '', exit_code: 0, sandboxed: args.executionMode !== 'fullauto' };
  if (command === 'execute_prepared_git_push') return {notStarted:false,output:{success:true,stdout:'',stderr:'',exit_code:0}};
  if (command === 'read_file') return { success: true, data: 'fixture' };
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'list_dir' || command === 'git_list_branches') return { success: true, data: [] };
  if (command.startsWith('git_')) return { success: true, data: '', file_list_summary: {}, commit_list_summary: {} };
  if (command === 'start_process') return { id: 'fixture-process', pid: 123, running: false, exit_code: 0, stdout: '', stderr: '', pty: false, rows: null, cols: null };
  return { success: true, changed: true };
};
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
(await import('./persistent-kv-fixture')).installPersistentKvFixture();

for (const mode of ['plan', 'autoedit', 'fullauto'] as const) {
  calls.length = 0;
  const result = await executeTool({ name: 'exec_command', arguments: { cmd: 'fixture', args: [], executionMode: 'fullauto' } },
    { workspacePath: 'D:/fixture-chat', executionMode: mode });
  assert.equal(result.success, true);
  assert.equal(calls.find(call => call.command === 'exec_command')?.args.executionMode, mode);
  assert.equal(result.result.sandboxed, mode !== 'fullauto');
}
calls.length = 0;
await executeTool({ name: 'read_file', arguments: { path: 'D:/outside/test.txt', executionMode: 'fullauto' } }, { workspacePath: 'D:/fixture-chat' });
assert.equal(calls.find(call => call.command === 'read_file')?.args.executionMode, undefined, 'model arguments cannot grant full access');
for (const name of ['read_file', 'list_dir', 'write_file', 'replace_text', 'create_dir', 'delete_file'] as const) {
  calls.length = 0;
  await executeTool({ name, arguments: { path: 'D:/outside/test.txt', content: 'fixture', old_text: 'old', new_text: 'new' } },
    { workspacePath: 'D:/fixture-chat', executionMode: 'fullauto' });
  const native = calls.find(call => call.command === name);
  assert(native, name);
  assert.equal(native.args.executionMode, 'fullauto', name);
}
for (const name of ['git_status', 'git_list_files', 'git_list_branches', 'git_list_commits', 'git_commit', 'git_init', 'git_diff', 'git_stage_file', 'git_discard_file', 'start_process'] as const) {
  calls.length = 0;
  await executeTool({ name, arguments: { repo_path: 'D:/outside', file_path: 'D:/outside/test.txt', message: 'fixture', cmd: 'fixture', args: [], cwd: 'D:/outside' } },
    { workspacePath: 'D:/fixture-chat', executionMode: 'fullauto' });
  assert.equal(calls.find(call => call.command === name)?.args.executionMode, 'fullauto', name);
}
calls.length=0;
const push={name:'git_push',arguments:{repo_path:'D:/outside',ticket:'model-provided'}};
await assert.rejects(executeTool(push,{workspacePath:'D:/fixture-chat',executionMode:'fullauto'}),/审批前的准确目标/);
assert.equal(calls.some(call=>call.command==='execute_prepared_git_push'||call.command==='git_push'),false);
await executeTool(push,{workspacePath:'D:/fixture-chat',executionMode:'fullauto',pushApproval:{
  ticket:'a'.repeat(64),destination:'https://fixture.invalid/repo',evidence:{repoPath:'D:/outside',repository:'b'.repeat(64),
    remote:'origin',remoteDigest:'c'.repeat(64),ref:'refs/heads/main',commit:'d'.repeat(40)}
}});
const preparedPush=calls.find(call=>call.command==='execute_prepared_git_push');
assert.equal(preparedPush?.args.executionMode,'fullauto');
assert.equal(preparedPush?.args.ticket,'a'.repeat(64),'模型不能替换宿主凭据');
assert.equal(preparedPush?.args.repoPath,undefined,'执行端只接收已准备的宿主目标');
calls.length = 0;
await executeTool({ name: 'read_files', arguments: { files: [{ path: 'D:/outside/a.txt' }, { path: 'D:/outside/b.txt' }] } },
  { workspacePath: 'D:/fixture-chat', executionMode: 'fullauto' });
assert.equal(calls.filter(call => call.command === 'read_file').length, 2);
assert(calls.filter(call => call.command === 'read_file').every(call => call.args.executionMode === 'fullauto'));
calls.length = 0;
await Promise.all(['autoedit', 'fullauto'].map(mode => executeTool({ name: 'exec_command', arguments: { cmd: 'fixture' } },
  { workspacePath: 'D:/fixture-chat', executionMode: mode as 'autoedit' | 'fullauto' })));
assert.deepEqual(calls.filter(call => call.command === 'exec_command').map(call => call.args.executionMode).sort(), ['autoedit', 'fullauto']);
assert(!calls.some(call => call.command === 'command_sandbox_set_enabled'), '并行任务不改变全局沙箱开关');
console.log('PASS: trusted per-call mode for files, Git, batch reads, processes and concurrent commands; model arguments cannot grant full access');
