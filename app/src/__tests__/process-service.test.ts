import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkProcessService, detectProcessService, serviceCheckUrl } from '../api/processService';
import { liveProcessHandle, managedProcesses, refreshLiveProcesses, startProcess } from '../api/processes';
import { executeTool } from '../api/tools';

const snapshot = { id: 'service-fixture', pid: 231, running: true, exit_code: null as number | null,
  stdout: 'Local: http://127.0.0.1:4321/\n', stderr: '', pty: false, rows: null, cols: null };
let response: Record<string, unknown> | undefined;
let pending: (() => void) | undefined;
let hold = false;
let reject = false;
let cancels = 0;
let failCancel = false;
let failRefresh = false;
const calls: string[] = [];
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: any) => {
  if (command === 'prepare_process_action') return '1'.repeat(64); if (command === 'discard_process_action') return;
  calls.push(command);
  if (command === 'cancel_command') { cancels++; if (failCancel) throw new Error('cancel failed'); return; }
  if (command === 'process_status_summaries') { if (failRefresh) throw new Error('refresh failed'); return [{ ...snapshot }]; }
  if (command === 'check_process_service') {
    if (hold) await new Promise<void>(resolve => { pending = resolve; });
    if (reject) throw new Error('检测通道失败');
    return { process_id: snapshot.id, pid: snapshot.pid, url: args.url, ready: true, http_status: 200,
      elapsed_ms: 12, body_preview: '{"ok":true}', body_truncated: false, error: '', ...response };
  }
  return { ...snapshot };
} } } });

test('服务地址限制及从真实进程输出识别地址', async () => {
  for (const url of ['http://localhost:3000/a', 'http://127.0.0.1/', 'https://[::1]:8443/']) assert.equal(serviceCheckUrl(url), new URL(url).href);
  assert.equal(serviceCheckUrl('http://localhost:3000/a#hash'), 'http://localhost:3000/a');
  for (const url of ['', 'invalid', 'file:///a', 'http://example.com/', 'http://192.168.1.1/', 'http://0.0.0.0:3000/',
    'http://localhost:0/', 'http://user:pass@localhost/', 'http://tauri.localhost/', 'http://localhost./', 'http://localhost/\n',
    'http://localhost/' + 'a'.repeat(8200), undefined, 100]) assert.throws(() => serviceCheckUrl(url as string));
  await startProcess('node', ['server.mjs'], undefined, false, undefined, undefined, 'D:/service');
  assert.equal(await detectProcessService(liveProcessHandle(snapshot.id)!, 'D:/service'), 'http://127.0.0.1:4321/');
  snapshot.stdout = ''; assert.equal(await detectProcessService(liveProcessHandle(snapshot.id)!, 'D:/service'), '');
  await assert.rejects(detectProcessService('old', 'D:/service'), /不能恢复控制/);
});

test('服务检测结果、重复防护、错误/取消及迟到生命周期边界', async () => {
  const handle = liveProcessHandle(snapshot.id)!;
  const url = 'http://127.0.0.1:4321/health';
  const checked = await checkProcessService(handle, 'D:/service', url);
  assert.equal(checked.ready, true); assert.ok(checked.checkedAt > 0);
  assert.equal(managedProcesses().find(item => item.handle === handle)?.exitCode, null);
  await assert.rejects(checkProcessService(handle, 'D:/other', url), /不能恢复控制/);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(checkProcessService(handle, 'D:/service', url, aborted.signal), /abort/i);
  hold = true;
  const first = checkProcessService(handle, 'D:/service', url);
  await assert.rejects(checkProcessService(handle, 'D:/service', url), /正在检测/);
  pending!(); await first;
  const controller = new AbortController();
  const cancelled = checkProcessService(handle, 'D:/service', url, controller.signal);
  controller.abort(); failCancel = true; controller.abort();
  pending!(); await assert.rejects(cancelled, /abort/i); failCancel = false;
  assert.equal(cancels, 1);
  const failedController = new AbortController();
  const failedCancel = checkProcessService(handle, 'D:/service', url, failedController.signal);
  failCancel = true; failedController.abort(); pending!(); await assert.rejects(failedCancel, /abort/i); failCancel = false;
  hold = false; reject = true; failRefresh = true;
  await assert.rejects(checkProcessService(handle, 'D:/service', url), /检测通道失败/);
  reject = false; failRefresh = false;
  for (const invalid of [{ process_id: 'foreign' }, { pid: 999 }, { url: 'http://localhost:1111/' }]) {
    response = invalid; await assert.rejects(checkProcessService(handle, 'D:/service', url), /身份或生命周期/);
  }
  response = undefined; hold = true;
  const ended = checkProcessService(handle, 'D:/service', url);
  snapshot.running = false; snapshot.exit_code = 7; await refreshLiveProcesses(); pending!();
  await assert.rejects(ended, /身份或生命周期/); hold = false;
  assert.equal(managedProcesses().find(item => item.handle === handle)?.exitCode, 7);
  await assert.rejects(checkProcessService(handle, 'D:/service', url), /进程已退出/);
  snapshot.pid++; snapshot.running = true; snapshot.exit_code = null;
  await startProcess('node', [], undefined, false, undefined, undefined, 'D:/service');
  await assert.rejects(checkProcessService(handle, 'D:/service', url), /不能恢复控制/);
});

test('Agent原有process_status的可选HTTP验证确实执行并返回失败而非伪通过', async () => {
  const context = { workspacePath: 'D:/service' };
  const tool = { name: 'process_status', arguments: { process_id: snapshot.id, check_url: 'http://127.0.0.1:4321/health' } };
  response = { ready: false, http_status: 503, error: 'HTTP 503' };
  const failed = await executeTool(tool, context);
  assert.equal(failed.success, false); assert.equal(failed.error, 'HTTP 503');
  assert.equal(failed.result.service_check.http_status, 503);
  response = undefined;
  const passed = await executeTool(tool, context);
  assert.equal(passed.success, true); assert.equal(passed.error, undefined);
  assert.equal(passed.result.service_check.ready, true);
  const status = await executeTool({ name: 'process_status', arguments: { process_id: snapshot.id } }, context);
  assert.equal(status.success, true); assert.equal(status.result.service_check, undefined);
  assert.ok(calls.includes('check_process_service'));
});
