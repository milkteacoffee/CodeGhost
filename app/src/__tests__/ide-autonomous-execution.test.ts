import assert from 'node:assert/strict';
import test from 'node:test';
import { executeHeadless } from '../api/headless';
import { ideExecutionMode, idePermissionPolicy, ideApprovalRequest, type IdePermissionMode } from '../api/idePermissions';
import { EMPTY_POLICY, evaluatePolicy, callShape } from '../api/permissionPolicy';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { getAgentSettings, saveAgentSettings } from '../api/agentSettings';
import type { Session } from '../data/types';

const storage = new Map<string, string>();
const nativeCalls: string[] = [];
const invoke = createPersistentKvFixture(async command => {
  nativeCalls.push(command);
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'read_file') return { success: true, data: 'independent fixture' };
  if (command === 'exec_command') return { success: true, exit_code: 0, stdout: 'fixture passed', stderr: '', sandboxed: false };
  return null;
});
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });

test('显式自主模式不会因存在审批通道降级；旧权限语义与无回调CLI保持', async () => {
  const modes: (IdePermissionMode | undefined)[] = ['fullauto', 'plan', 'safe', 'ask-all', 'read-only', 'confirm-changes', undefined];
  for (const mode of modes) {
    for (const interactive of [false, true]) {
      assert.equal(ideExecutionMode(mode, interactive), mode === 'plan' ? 'plan' : mode === 'fullauto' || !interactive ? 'fullauto' : 'autoedit');
    }
    const result = await executeHeadless({ prompt: '独立模式传递测试', workspace: '/fixture-autonomous', outputFormat: 'json', allowWrite: mode !== 'read-only' }, {
      checkpoint: false, idePermissionMode: mode, onApprovalRequest: async () => 'approve',
      run: async (_prompt, options) => {
        assert.equal(options.mode, ideExecutionMode(mode, true));
        assert.equal(options.allowedTools?.includes('exec_command'), mode !== 'read-only');
        assert.equal(options.enforcePolicyApprovals, Boolean(mode));
        assert.equal(await options.onApprovalRequest?.({ tool: { name: 'exec_command', arguments: { cmd: 'fixture' } }, summary: '显式确认', highRisk: true }), 'approve');
        return { text: '模式已验证', thinking: '', providerId: 'deepseek', model: 'fixture', usage: { inputTokens: 0, outputTokens: 0 },
          usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
      },
    });
    assert.equal(result.exitCode, 0, result.text);
  }
});
test('自主执行保留禁止、须确认和白名单边界，不新增普通审批规则', () => {
  assert.deepEqual(idePermissionPolicy(EMPTY_POLICY, 'fullauto', ['write_file', 'exec_command']), EMPTY_POLICY);
  const base = { ...EMPTY_POLICY, deny: [{ tool: 'delete_file' }], ask: [{ tool: 'exec_command' }] };
  const policy = idePermissionPolicy(base, 'fullauto', []);
  assert.equal(evaluatePolicy(policy, callShape('delete_file', {})).decision, 'deny');
  assert.equal(evaluatePolicy(policy, callShape('exec_command', {})).bucket, 'ask');
  assert.equal(ideApprovalRequest({ tool: { name: 'exec_command', arguments: {} }, summary: '', highRisk: false }, base, 'fullauto').forcePrompt, true);
});

test('真实共享Agent经headless接收自主模式；审批超时后最终事件与持久化Markdown一致', async () => {
  saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false,
    autoVerifyAfterEdits: false, memoryRecallEnabled: false });
  const markdown = '# 独立夹具结果\n\n```ts\nconst answer = 42;\n```\n\n|项|结果|\n|---|---|\n|本地|通过|';
  for (const mode of ['fullauto', 'confirm-changes'] as const) {
    nativeCalls.length = 0;
    let requests = 0, approvals = 0;
    const saved: Session[] = [], finals: string[] = [];
    globalThis.fetch = async () => {
      requests++;
      const tool = requests === 1 ? 'read_file' : requests === 2 ? 'exec_command' : undefined;
      const delta = tool ? { content: requests === 2 ? markdown : '', tool_calls: [{ index: 0, id: 'fixture-' + requests,
        type: 'function', function: { name: tool, arguments: JSON.stringify(tool === 'read_file' ? { path: 'fixture.txt' } : { cmd: 'fixture', args: [] }) } }] }
        : { content: markdown };
      return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    const result = await executeHeadless({ prompt: '读取说明并执行检查', workspace: '/fixture-autonomous', model: 'DeepSeek V3.2',
      outputFormat: 'json', allowWrite: true }, { checkpoint: false, idePermissionMode: mode,
      resolveModel: () => ({ providerId: 'deepseek', model: 'DeepSeek V3.2', apiKey: 'independent-fixture-key' }),
      onApprovalRequest: async () => { approvals++; return 'timeout'; },
      persistSession: async value => { saved.push(value); },
      onEvent: event => { if (event.type === 'result') finals.push(String(event.text)); },
    });
    assert.equal(approvals, mode === 'fullauto' ? 0 : 1);
    assert.equal(nativeCalls.includes('exec_command'), mode === 'fullauto');
    assert.ok(result.text.includes(markdown));
    if (mode !== 'fullauto') { assert.match(result.text, /超时/); assert.doesNotMatch(result.text, /用户拒绝|你拒绝|按你的决定/); }
    const body = saved.at(-1)?.messages.filter(message => message.t === 'text').at(-1);
    assert.equal(body?.t === 'text' ? body.text : undefined, result.text);
    assert.equal(finals.at(-1), result.text);
  }
});
