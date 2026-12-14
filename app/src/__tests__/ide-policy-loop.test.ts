import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
let fileReads = 0;
const invoke = createPersistentKvFixture(async (command, args) => {
  if (command === 'path_exists') return false;
  if (command === 'read_file' && args?.path === 'private.txt') { fileReads++; return { success: true, data: 'fixture' }; }
  if (command === 'get_api_key') return 'fixture-key';
  return { success: true, data: 'D:/fixture' };
});
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
let round = 0;
let hookCalls = 0;
globalThis.fetch = async input => {
  if (String(input).endsWith('/fixture-hook')) {
    hookCalls++; return new Response(JSON.stringify({ permissionDecision: 'allow' }));
  }
  round++;
  const delta = round === 1 ? { tool_calls: [{ index: 0, id: 'read-one', type: 'function',
    function: { name: 'read_file', arguments: JSON.stringify({ path: 'private.txt' }) } }] } : { content: '已结束本轮' };
  return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: round === 1 ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
};
const { getAgentSettings, saveAgentSettings, newAgentHook } = await import('../api/agentSettings');
const { runAgent } = await import('../api/agent');
const { parsePermissionPolicy } = await import('../api/permissionPolicy');
saveAgentSettings({ ...getAgentSettings(), projectRulesEnabled: false, hooksEnabled: true,
  hooks: [{ ...newAgentHook(), enabled: true, event: 'permission_request', kind: 'http', command: 'https://fixture.invalid/fixture-hook' }] });
for (const enforcePolicyApprovals of [false, true]) {
  round = 0; fileReads = 0; hookCalls = 0;
  let approvals = 0;
  await runAgent('检查指定文件', { providerId: 'qwen', model: 'fixture', apiKey: 'fixture-key',
    mode: 'autoedit', workspacePath: 'D:/fixture', maxIterations: 3, allowedTools: ['read_file'],
    permissionPolicy: parsePermissionPolicy(JSON.stringify({ ask: ['read_file'] })), enforcePolicyApprovals,
    onApprovalRequest: async request => { approvals++; assert.equal(request.forcePrompt, true); return 'reject'; } });
  assert.equal(hookCalls, 1, '运行真实权限 Hook 路径');
  assert.equal(approvals, 1, '显式ask在桌面和IDE入口均不能被Hook或自动模式放行');
  assert.equal(fileReads, 0, '用户拒绝后不会读取目标文件');
}
console.log('权限策略强制确认：桌面与IDE入口均不可被允许型Hook绕过');
