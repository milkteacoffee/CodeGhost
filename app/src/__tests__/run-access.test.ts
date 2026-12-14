import assert from 'node:assert/strict';
import test from 'node:test';
import { beginRunAccess, revokeRunAccess, runAccessActive } from '../api/runAccess';
import { toolExecutionMode } from '../api/executionAccess';
import type { AgentOptions } from '../api/agentTypes';
const calls: Array<{ name: string; args: any }> = [];
const invoke = async (name: string, args: any) => { calls.push({ name, args }); return name === 'begin_run_access' ? 'a'.repeat(64) : undefined; };
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __CODEGHOST_NATIVE_RUN_ACCESS__: true,
  __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } } });
const base: AgentOptions = { providerId: 'fixture', model: 'fixture', workspacePath: 'D:/project/src', projectRootPath: 'D:/project', mode: 'fullauto', runId: 'run-1' };
test('任务根、范围和电脑授权由宿主签发；只读和子任务不能继承整机访问', async () => {
  for (const extra of [{}, { accessScope: 'project' as const }, { isSubAgent: true }, { readOnlySubAgent: true }, { interactionMode: 'chat' as const }]) {
    const token = await beginRunAccess({ ...base, computerAllowed: true, computerTarget: 'target', ...extra });
    assert.equal(token, 'a'.repeat(64));
    const request = calls.at(-1)!.args.request;
    assert.equal(request.workspacePath, 'D:/project'); assert.equal(request.executionMode, 'fullauto');
    const restricted = Boolean(extra.isSubAgent || extra.readOnlySubAgent || extra.interactionMode === 'chat' || extra.accessScope === 'project');
    assert.equal(request.accessScope, restricted ? 'project' : 'machine');
    assert.equal(request.computer, !extra.isSubAgent && !extra.readOnlySubAgent && extra.interactionMode !== 'chat');
  }
  await revokeRunAccess('a'.repeat(64)); assert.equal(calls.at(-1)!.name, 'revoke_run_access');
  assert.deepEqual(toolExecutionMode('plan', true, 'host-only'), { grant: 'host-only', readOnly: true });
  assert.deepEqual(toolExecutionMode('fullauto', false, 'host-only'), { grant: 'host-only', readOnly: false });
  assert.equal(toolExecutionMode('fullauto', true), 'autoedit');
});

test('自动电脑控制与文件范围独立；计划模式不得激活输入授权', async () => {
  await beginRunAccess({ ...base, accessScope: 'project', computerAllowed: true, computerTarget: 'desktop-auto' });
  assert.equal(calls.at(-1)!.args.request.computer, true);
  assert.equal(calls.at(-1)!.args.request.accessScope, 'project');
  await beginRunAccess({ ...base, mode: 'plan', computerAllowed: true, computerTarget: 'desktop-auto' });
  assert.equal(calls.at(-1)!.args.request.computer, false);
  assert.equal(calls.at(-1)!.args.request.readOnly, true);
});
test('只读主宿主沿用主任务身份但不得申请写入、整机或电脑授权', async () => {
  await beginRunAccess({ ...base, hostReadOnly: true, accessScope: 'machine', computerAllowed: true, computerTarget: 'desktop-auto' });
  const request = calls.at(-1)!.args.request;
  assert.equal(request.readOnly, true);
  assert.equal(request.accessScope, 'project');
  assert.equal(request.computer, false);
  assert.equal(request.runId, 'run-1');
});
test('离线夹具与无目录对话不能签发真实授权', async () => {
  const length = calls.length;
  await beginRunAccess({ ...base, workspacePath: undefined });
  window.__CODEGHOST_NATIVE_RUN_ACCESS__ = false;
  await beginRunAccess(base); assert.equal(calls.length, length);
  window.__CODEGHOST_NATIVE_RUN_ACCESS__ = true;
});
test('默认与显式审批策略、随机run和本轮状态查询沿用宿主合同', async () => {
  for (const extra of [{}, { approvalPolicy: 'fullauto' as const }, { mode: 'autoedit' as const }, { accessScope: 'machine' as const }]) {
    await beginRunAccess({ ...base, projectRootPath: undefined, mode: undefined, runId: undefined, ...extra });
    const request = calls.at(-1)!.args.request;
    assert.equal(request.workspacePath, base.workspacePath); assert.ok(request.runId);
    assert.equal(request.executionMode, extra.mode || extra.approvalPolicy || 'autoedit');
    assert.equal(request.computer, false);
  }
  await runAccessActive('a'.repeat(64)); assert.equal(calls.at(-1)!.name, 'run_access_active');
  assert.equal(toolExecutionMode('autoedit', false), 'autoedit');
  const tauri = window.__TAURI_INTERNALS__; const legacy = window.__TAURI__;
  delete (window as any).__TAURI_INTERNALS__; delete (window as any).__TAURI__;
  const length = calls.length; await beginRunAccess(base); assert.equal(calls.length, length);
  window.__TAURI_INTERNALS__ = tauri; window.__TAURI__ = legacy;
});
