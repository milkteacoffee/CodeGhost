import assert from 'node:assert/strict';
import { createActivityStore, toolActivity } from '../api/agentActivity';
import { companionLine, COMPANION_STATES } from '../data/companion';

const store = createActivityStore();
let notifications = 0;
const unsubscribe = store.subscribe(() => { notifications++; });
const first = store.begin('work:first', 'D:/first');
first.publish({ phase: 'coding', detail: '正在修改代码文件', file: 'src/demo.ts' });
const snapshot = store.get('work:first');
const before = notifications;
for (let index = 0; index < 1000; index++) first.publish({ phase: 'coding', detail: '正在修改代码文件', file: 'src/demo.ts' });
assert.strictEqual(store.get('work:first'), snapshot);
assert.equal(notifications, before, '相同状态不会因 token 高频重复通知');

const other = store.begin('work:other', 'D:/other');
other.publish({ phase: 'waiting', detail: '等待审批' });
assert.strictEqual(store.get('work:first'), snapshot, '后台任务不能污染前台会话');
const replacement = store.begin('work:first', 'D:/replacement');
first.publish({ phase: 'error', detail: '旧回调' });
first.finish('done', '旧完成');
assert.equal(store.get('work:first')?.workspacePath, 'D:/replacement');
assert.equal(store.get('work:first')?.phase, 'thinking', '旧轮次不能覆盖新轮次');

replacement.publish({ phase: 'stopping', detail: '正在停止' });
replacement.publish({ phase: 'responding', detail: '迟到输出' });
assert.equal(store.get('work:first')?.phase, 'stopping');
replacement.finish('stopped', '已停止');
replacement.publish({ phase: 'coding', detail: '迟到工具' });
replacement.finish('done', '模型自报成功');
assert.equal(store.get('work:first')?.phase, 'stopped', '终态不能被迟到消息覆盖');
other.finish('attention', '验证失败');
other.publish({ phase: 'done', detail: '声称完成' });
assert.equal(store.get('work:other')?.phase, 'attention');

const previewStore = createActivityStore(() => 9000, processId => processId === 'process-live' ? 'handle-live' : undefined);
const previewRun = previewStore.begin('preview:live', 'D:/preview');
const start = { name: 'start_process', arguments: { cmd: 'npm', args: ['run', 'dev'] } };
previewRun.toolStarted(start);
previewRun.toolFinished(start, { success: true, result: { id: 'process-live', pid: 4242, running: true, stdout: '', stderr: '' } });
const origin = previewStore.get('preview:live')!.entries.find(entry => entry.tool === 'start_process')!;
assert.equal(origin.previewUrl, undefined, '启动时尚无 ready URL');
const status = { name: 'process_status', arguments: { process_id: 'process-live' } };
previewRun.toolStarted(status);
previewRun.toolFinished(status, { success: true, result: { id: 'process-live', pid: 4242, running: true, stdout: 'VITE ready\n  Local: http://local', stderr: '' } });
assert.equal(previewStore.get('preview:live')!.entries.find(entry => entry.id === origin.id)?.previewUrl, undefined, '尚未结束的输出行不能生成预览地址');
const statusTail = { name: 'process_status', arguments: { process_id: 'process-live' } };
previewRun.toolStarted(statusTail);
previewRun.toolFinished(statusTail, { success: true, result: { id: 'process-live', pid: 4242, running: true, stdout: 'host:5173/\n', stderr: '' } });
assert.equal(previewStore.get('preview:live')!.entries.find(entry => entry.id === origin.id)?.previewUrl, 'http://localhost:5173/', '后续轮询 ready URL 回写到本轮启动记录');
const mismatched = { name: 'process_status', arguments: { process_id: 'process-live' } };
previewRun.toolStarted(mismatched);
previewRun.toolFinished(mismatched, { success: true, result: { id: 'process-live', pid: 7, running: true, stdout: 'Local: http://localhost:9999/\\n', stderr: '' } });
assert.equal(previewStore.get('preview:live')!.entries.find(entry => entry.id === origin.id)?.previewUrl, 'http://localhost:5173/', 'PID 不匹配时不接受被复用的进程ID输出');
previewRun.finish('done', '完成');
const lateStatus = { name: 'process_status', arguments: { process_id: 'process-live' } };
previewRun.toolStarted(lateStatus);
previewRun.toolFinished(lateStatus, { success: true, result: { id: 'process-live', pid: 4242, running: true, stdout: 'Local: http://localhost:8181/\\n', stderr: '' } });
assert.equal(previewStore.get('preview:live')!.entries.find(entry => entry.id === origin.id)?.previewUrl, 'http://localhost:5173/', '终态任务忽略迟到进程输出');

function createPreviewLifecycleFixture() {
  const activity = createActivityStore(() => 10000, processId => processId === 'process-lifecycle' ? 'handle-lifecycle' : undefined);
  const run = activity.begin('preview:lifecycle', 'D:/preview');
  const snapshot = { id: 'process-lifecycle', pid: 5151, running: true, stdout: 'Local: http://localhost:5173/\n', stderr: '' };
  const start = { name: 'start_process', arguments: { cmd: 'npm', args: ['run', 'dev'] } };
  run.toolStarted(start);
  const originId = activity.get('preview:lifecycle')!.entries.find(entry => entry.tool === 'start_process')!.id;
  const origin = () => {
    const entry = activity.get('preview:lifecycle')!.entries.find(entry => entry.id === originId);
    assert.ok(entry, '预览生命周期更新必须保留本轮原启动记录');
    return entry;
  };
  const beginProcessTool = (name: 'process_status' | 'stop_process', changes: Partial<typeof snapshot>, success = true, requestedId = snapshot.id) => {
    const tool = { name, arguments: { process_id: requestedId } };
    run.toolStarted(tool);
    return () => run.toolFinished(tool, { success, result: { ...snapshot, stdout: '', ...changes } });
  };
  return { run, start, snapshot, origin, beginProcessTool };
}

for (const [running, stopping] of [[false, false], [true, true]] as const) {
  const fixture = createPreviewLifecycleFixture();
  if (stopping) fixture.run.publish({ phase: 'stopping', detail: '正在停止' });
  fixture.run.toolFinished(fixture.start, { success: true, result: { ...fixture.snapshot, running } });
  assert.equal(fixture.origin().previewUrl, undefined, stopping ? '停止阶段的启动结果即使包含本机 URL 也不能生成预览地址' : '已退出的启动结果即使包含本机 URL 也不能生成预览地址');
  if (!stopping) {
    const finishLateStatus = fixture.beginProcessTool('process_status', { running: true, stdout: 'Local: http://localhost:8181/\n' });
    finishLateStatus();
    assert.equal(fixture.origin().previewUrl, undefined, '启动时已退出的进程不能被迟到 running 输出复活');
  }
}

for (const toolName of ['process_status', 'stop_process'] as const) {
  for (const stopping of [false, true]) {
    const fixture = createPreviewLifecycleFixture();
    fixture.run.toolFinished(fixture.start, { success: true, result: fixture.snapshot });
    assert.equal(fixture.origin().previewUrl, 'http://localhost:5173/', '运行中的启动结果生成本机预览地址');
    const finishLateStatus = fixture.beginProcessTool('process_status', { running: true, stdout: 'Local: http://localhost:8181/\n' });
    const finishExit = fixture.beginProcessTool(toolName, { running: false, stdout: 'Local: http://localhost:9999/\n' });
    if (stopping) fixture.run.publish({ phase: 'stopping', detail: '正在停止' });
    finishExit();
    assert.equal(fixture.origin().previewUrl, undefined, `${toolName} 确认匹配 id+pid 已退出时清除原启动预览地址（stopping=${stopping}）`);
    finishLateStatus();
    assert.equal(fixture.origin().previewUrl, undefined, `${toolName} 确认退出后，在途 running 输出不能复活原预览地址（stopping=${stopping}）`);
  }

  for (const [reason, success, requestedId, changes] of [
    ['执行失败', false, 'process-lifecycle', { running: false }],
    ['仍在运行', true, 'process-lifecycle', { running: true }],
    ['未确认退出', true, 'process-lifecycle', { running: undefined }],
    ['返回 ID 不匹配', true, 'process-lifecycle', { id: 'process-other', running: false }],
    ['PID 不匹配', true, 'process-lifecycle', { pid: 7, running: false }],
    ['请求 ID 不匹配', true, 'process-other', { running: false }],
    ['本轮未启动的进程', true, 'process-other', { id: 'process-other', running: false }],
  ] as const) {
    const fixture = createPreviewLifecycleFixture();
    fixture.run.toolFinished(fixture.start, { success: true, result: fixture.snapshot });
    assert.equal(fixture.origin().previewUrl, 'http://localhost:5173/', '误清除回归必须从有效预览地址开始');
    const finishResult = fixture.beginProcessTool(toolName, changes, success, requestedId);
    if (toolName === 'stop_process') fixture.run.publish({ phase: 'stopping', detail: '正在停止' });
    finishResult();
    assert.equal(fixture.origin().previewUrl, 'http://localhost:5173/', `${toolName} ${reason}时不能误清除原启动预览地址`);
  }
}

const live = store.begin('work:live', 'D:/live');
for (let index = 0; index < 90; index++) store.begin(`work:${index}`, 'D:/test').finish('done', '结束');
assert.equal(store.get('work:0'), undefined, '已结束的活动记录有上限');
assert.equal(store.get('work:live')?.ended, false, '清理不淘汰运行中的任务');
live.finish('error', '连接失败');
assert.equal(store.get('work:live')?.phase, 'error');
unsubscribe();
const finalNotifications = notifications;
store.begin('work:after-unsubscribe', 'D:/test');
assert.equal(notifications, finalNotifications);

assert.deepEqual(toolActivity({ name: 'write_file', arguments: { path: 'src/a\u0000.ts', content: 'secret source' } }), { phase: 'coding', detail: '正在修改代码文件', file: 'src/a.ts' });
assert.equal(toolActivity({ name: 'discover_project_checks', arguments: {} }).phase, 'reading');
assert.equal(toolActivity({ name: 'exec_command', arguments: { cmd: 'npm', args: ['test'] } }, true).phase, 'verifying');
assert.equal(toolActivity({ name: 'exec_command', arguments: { cmd: 'echo', args: ['test'] } }).phase, 'running');
assert.equal(toolActivity({ name: 'custom_tool', arguments: { path: 42 } }).file, undefined);
assert.equal(toolActivity({ name: 'read_file', arguments: { path: 'a'.repeat(500) } }).file?.length, 240);
for (const phase of Object.keys(COMPANION_STATES) as Array<keyof typeof COMPANION_STATES>) {
  assert.ok(companionLine(phase, 0));
  assert.ok(companionLine(phase, -100));
  assert.ok(companionLine(phase, Number.NaN));
  assert.equal(companionLine(phase, 0), companionLine(phase, COMPANION_STATES[phase].lines.length));
}
console.log('编码精灵：会话隔离、迟到回调、终态、停止、高频去重、记录上限与文案测试通过');
