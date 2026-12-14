import assert from 'node:assert/strict';
import test from 'node:test';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { isolateLocalBudgetAdmission } from './local-budget-fixture';
import { verificationDigest } from '../api/verificationIdentity';
isolateLocalBudgetAdmission();
let configuration = '{invalid';
let hasPolicy = true;
let network = 0, nativeCommands = 0, nativePushes = 0, round = 0, approvals = 0;
let preparations = 0, discards = 0;
let nextTool: { name: string; arguments: Record<string, unknown> } = {
  name: 'exec_command', arguments: { cmd: 'git', args: ['status'], verification: false },
};
const storage = new Map<string, string>();
const invoke = async (command: string, args?: Record<string, unknown>) => {
  if (command === 'path_exists') return { success: true, data: args?.path === '.codeghost/permissions.json' && hasPolicy };
  if (command === 'read_file') return { success: true, data: configuration };
  if (command === 'prepare_git_push') {preparations++;return {ticket:'1'.repeat(64),repoPath:'D:/fixture',metadataPath:'D:/fixture/.git',
    commit:'a'.repeat(40),remote:'origin',reference:'refs/heads/main',remoteDigest:verificationDigest('https://fixture.invalid/repo'),destination:'https://fixture.invalid/repo'};}
  if (command === 'discard_git_push') {discards++;return;}
  if (command === 'execute_prepared_git_push') {nativePushes++;return {notStarted:false,output:{success:true,exit_code:0,stdout:'synthetic push',stderr:''}};}
  if (command === 'exec_command') { nativeCommands++; return { success: true, exit_code: 0, stdout: 'synthetic clean', stderr: '', workspace_changes: { paths: [], total: 0, complete: true } }; }
  if (command === 'git_push') { nativePushes++; return { success: true, data: 'synthetic push' }; }
  return { success: true, data: 'D:/fixture' };
};
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } } });
installPersistentKvFixture();
globalThis.fetch = async () => {
  network++;
  const delta = round++ === 0 ? { tool_calls: [{ index: 0, id: 'command', type: 'function', function: {
    name: nextTool.name, arguments: JSON.stringify(nextTool.arguments) } }] } : { content: '模型说明不替代执行证据。' };
  return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
};
const { runAgent } = await import('../api/agent');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false });
const options = { providerId: 'qwen', model: 'fixture', apiKey: 'synthetic-only', mode: 'autoedit' as const,
  workspacePath: 'D:/fixture', maxIterations: 3, maxContextTokens: 128000, allowedTools: ['exec_command'],
  onApprovalRequest: async () => { approvals++; return 'reject' as const; } };

test('损坏的权限策略在任何模型请求与原生命令前阻断', async () => {
  await assert.rejects(runAgent('检查仓库', options));
  assert.equal(network, 0); assert.equal(nativeCommands, 0);
});
test('显式allow可预授权精确命令，默认仍需人工确认', async () => {
  configuration = '{"allow":["exec_command(command:git status)"]}'; round = 0;
  await runAgent('检查仓库', options);
  assert.equal(nativeCommands, 1); assert.equal(approvals, 0);
  hasPolicy = false; round = 0; nativeCommands = 0;
  await runAgent('检查仓库', options);
  assert.equal(nativeCommands, 0); assert.equal(approvals, 1);
});

test('fullauto 下 git push 忽略 allow 与 approve-all，仍逐次确认', async () => {
  configuration = '{"allow":["git_push"]}'; hasPolicy = true; round = 0; approvals = 0; nativePushes = 0;
  nextTool = { name: 'git_push', arguments: { repo_path: 'D:/fixture' } };
  await runAgent('推送仓库', { ...options, mode: 'fullauto', allowedTools: ['git_push'],
    onApprovalRequest: async request => {
      approvals++;
      assert.equal(request.mandatory, true);
      assert.equal(request.forcePrompt, true);
      assert.match(request.summary,/refs\/heads\/main/);
      assert.ok(request.summary.includes('a'.repeat(40)));
      return 'approve-all';
    } });
  assert.equal(approvals, 1, '强制审批不受 fullauto 和 allow 规则覆盖');
  assert.equal(nativePushes, 0, 'approve-all 不能授权远程推送');
});

test('fullauto 下的危险操作只接受当前一次明确批准', async () => {
  configuration = '{"allow":["git_push"]}'; hasPolicy = true; round = 0; approvals = 0; nativePushes = 0;
  nextTool = { name: 'git_push', arguments: { repo_path: 'D:/fixture' } };
  await runAgent('推送仓库', { ...options, mode: 'fullauto', allowedTools: ['git_push'],
    onApprovalRequest: async request => {
      approvals++;
      assert.equal(request.mandatory, true);
      return 'approve';
    } });
  assert.equal(approvals, 1);
  assert.equal(nativePushes, 1, '明确单次批准后才调用原生推送工具');
});

test('fullauto 下直接递归删除命令也必须逐次确认', async () => {
  configuration = '{"allow":["exec_command"]}'; hasPolicy = true; round = 0; approvals = 0; nativeCommands = 0;
  nextTool = { name: 'exec_command', arguments: { cmd: 'rm', args: ['-rf', 'build'] } };
  await runAgent('清理构建目录', { ...options, mode: 'fullauto', allowedTools: ['exec_command'],
    onApprovalRequest: async request => {
      approvals++;
      assert.equal(request.mandatory, true);
      assert.match(request.summary, /递归删除/);
      return 'approve-all';
    } });
  assert.equal(approvals, 1);
  assert.equal(nativeCommands, 0, 'approve-all 不能授权递归删除');
});

test('审批前固定推送目标，审批期间改参后不执行并释放凭据', async () => {
  configuration = '{"allow":["git_push"]}';hasPolicy=true;round=0;nativePushes=0;preparations=0;discards=0;
  nextTool={name:'git_push',arguments:{repo_path:'D:/fixture'}};
  const failures:string[]=[];
  await runAgent('推送仓库',{...options,mode:'fullauto',allowedTools:['git_push'],
    onApprovalRequest:async request=>{
      assert.equal(preparations,1);
      assert.match(request.summary,/https:\/\/fixture.invalid\/repo/);
      assert.ok(request.summary.includes('a'.repeat(40)));
      request.tool.arguments.repo_path='D:/different';
      return 'approve';
    },onToolCall:(_call,result)=>{if(result.error)failures.push(result.error);}});
  assert.equal(nativePushes,0);assert.equal(discards,1);
  assert.ok(failures.some(value=>value.includes('APPROVAL_ARGUMENTS_CHANGED')));
});

test('非交互任务没有逐次审批回调时，allow 与 fullauto 不签发推送批准', async () => {
  configuration = '{"allow":["git_push"]}';hasPolicy=true;round=0;nativePushes=0;preparations=0;discards=0;
  nextTool={name:'git_push',arguments:{repo_path:'D:/fixture'}};
  await runAgent('推送仓库',{...options,mode:'fullauto',allowedTools:['git_push'],onApprovalRequest:undefined});
  assert.equal(preparations,1);assert.equal(nativePushes,0);assert.equal(discards,1);
});
