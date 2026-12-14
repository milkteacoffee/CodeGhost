import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backgroundWork } from '../api/backgroundWork';
import * as api from '../api/processes';
import { acquireUpdateIdle, hasUpdateBlockers, OPEN_BACKGROUND_MANAGER, openBackgroundManager, stopBackgroundProcess } from '../api/backgroundActivity';

const snapshot = { id: 'process-fixture', pid: 77, running: true, exit_code: null as number | null, stdout: '', stderr: '', pty: false, rows: null, cols: null };
const calls: string[] = [];
let summaries: unknown;
let fail = false;
let releaseStatus: (() => void) | undefined;
let hold = false;
let stops = 0;
let eventName = '';
let holdStart = false;
let rejectStart = false;
let releaseStart: (() => void) | undefined;
Object.assign(globalThis, { window: { dispatchEvent: (event: Event) => { eventName = event.type; },
  __TAURI_INTERNALS__: { invoke: async (name: string) => {
    if (name === 'prepare_process_action') return '1'.repeat(64); if (name === 'discard_process_action') return;
    calls.push(name);
    if (name === 'start_process') {
      if (rejectStart) { throw new Error('工作区未授权'); }
      if (holdStart) { await new Promise<void>(resolve => { releaseStart = resolve; }); }
    }
    if (name === 'process_status_summaries') {
      if (hold) { await new Promise<void>(resolve => { releaseStatus = resolve; }); }
      if (fail) { throw new Error('连接失败'); }
      return summaries ?? [{ id: snapshot.id, pid: snapshot.pid, running: snapshot.running, exit_code: snapshot.exit_code }];
    }
    if (name === 'stop_process') { stops++; snapshot.running = false; snapshot.exit_code = 0; }
    return { ...snapshot };
  } } } });

test('后台进程生命周期、刷新、更新保护和停止边界', async () => {
  let notified = 0;
  const unsubscribe = api.subscribeLiveProcesses(() => notified++);
  await api.refreshLiveProcesses(); await api.refreshLiveProcesses();
  assert.equal(api.hasRunningProcesses(), false);
  const beforeStart = notified;
  await api.startProcess('node', ['server.mjs'], 'D:/fixture', false, undefined, undefined, 'D:/fixture');
  assert.ok(notified > beforeStart, '启动立即通知，不依赖终端挂载');
  const first = api.liveProcessHandle(snapshot.id)!;
  assert.equal(api.managedProcesses()[0].command, 'node server.mjs');
  assert.equal(api.managedProcesses()[0].cwd, 'D:/fixture');
  assert.equal(hasUpdateBlockers(), true);
  await assert.rejects(acquireUpdateIdle(), /后台进程/);
  assert.equal(backgroundWork.getSnapshot().updating, false);
  fail = true;
  await assert.rejects(api.refreshLiveProcesses(), /核验失败/);
  assert.equal(api.hasRunningProcesses(), true);
  assert.equal(hasUpdateBlockers(), true);
  await assert.rejects(acquireUpdateIdle(), /核验失败/);
  assert.equal(backgroundWork.getSnapshot().updating, false);
  fail = false;
  for (const invalid of [null, {}, [], [{ ...snapshot, pid: 78 }], [{ ...snapshot, running: 'true' }], [{ ...snapshot }, { ...snapshot }]]) {
    summaries = invalid;
    if (invalid === null) { summaries = 'invalid'; }
    await assert.rejects(api.refreshLiveProcesses(), /核验失败/);
    assert.equal(api.liveProcessState(first, 'D:/fixture'), 'running');
  }
  summaries = undefined;
  hold = true;
  const read = api.refreshLiveProcesses();
  assert.equal(read, api.refreshLiveProcesses());
  await Promise.resolve();
  snapshot.running = false; snapshot.exit_code = 0;
  releaseStatus!(); await read; hold = false;
  assert.equal(api.hasRunningProcesses(), false, '自然退出无需可见终端即可收敛');
  assert.equal(api.registeredProcesses().find(process => process.id === snapshot.id)?.status, 'exited');
  assert.equal(hasUpdateBlockers(), false);
  await stopBackgroundProcess(first, 'D:/fixture');
  assert.equal(stops, 0, '已自然退出无需再次杀进程');
  const release = await acquireUpdateIdle();
  await assert.rejects(api.startProcess('node', [], undefined, false, undefined, undefined, 'D:/fixture'), /更新重启/);
  release();
  snapshot.running = true; snapshot.pid = 88; snapshot.exit_code = null;
  await api.startProcess('node', ['new.mjs'], undefined, true, 24, 80, 'D:/fixture');
  const second = api.liveProcessHandle(snapshot.id)!;
  assert.notEqual(first, second);
  await assert.rejects(stopBackgroundProcess(first, 'D:/fixture'), /不能恢复控制|身份/);
  await assert.rejects(stopBackgroundProcess(second, 'D:/other'), /不能恢复控制/);
  assert.equal(stops, 0);
  await stopBackgroundProcess(second, 'D:/fixture');
  assert.equal(stops, 1);
  assert.equal(api.hasRunningProcesses(), false);
  assert.equal(api.registeredProcesses().find(process => process.id === snapshot.id)?.status, 'stopped');
  assert.equal(api.liveProcessState('unknown', 'D:/fixture'), undefined);
  openBackgroundManager(); assert.equal(eventName, OPEN_BACKGROUND_MANAGER);
  assert.ok(calls.includes('process_status_summaries'));
  unsubscribe();
});

test('身份替换期间的迟到核验不能关闭新进程', async () => {
  snapshot.running = true; snapshot.pid = 91;
  await api.startProcess('node', [], undefined, false, undefined, undefined, 'D:/fixture');
  const first = api.liveProcessHandle(snapshot.id)!;
  summaries = [{ ...snapshot, running: false }]; hold = true;
  const pending = api.refreshLiveProcesses(); await Promise.resolve();
  snapshot.pid = 92;
  await api.startProcess('node', [], undefined, false, undefined, undefined, 'D:/fixture');
  releaseStatus!(); await pending; hold = false; summaries = undefined;
  assert.equal(api.liveProcessState(first, 'D:/fixture'), undefined);
  assert.equal(api.hasRunningProcesses(), true);
  await stopBackgroundProcess(api.liveProcessHandle(snapshot.id)!, 'D:/fixture');
  assert.equal(hasUpdateBlockers(), false);
});

test('启动握手中的停止请求会交接到受控进程清理，失败不遗留任务锁', async () => {
  rejectStart = true;
  await assert.rejects(api.startProcess('node', [], undefined, false, undefined, undefined, undefined, new AbortController().signal), /工作区未授权/);
  rejectStart = false;
  assert.equal(backgroundWork.getSnapshot().work.length, 0);
  snapshot.id = 'process-start-cancel'; snapshot.pid = 111; snapshot.running = true; snapshot.exit_code = null;
  holdStart = true;
  const pending = api.startProcess('node', [], undefined, false, undefined, undefined, 'D:/fixture');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(releaseStart);
  const work = backgroundWork.getSnapshot().work[0];
  assert.equal(work.kind, 'process-start');
  backgroundWork.stop(work.id);
  assert.equal(backgroundWork.getSnapshot().work.length, 1);
  releaseStart!(); await pending; holdStart = false;
  assert.equal(api.hasRunningProcesses(), false);
  assert.equal(backgroundWork.getSnapshot().work.length, 0);
});
