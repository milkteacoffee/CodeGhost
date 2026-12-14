import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-native-stop-closeout-'));
const app = fileURLToPath(new URL('..', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/native-stop-closeout-process.mjs', import.meta.url));
fs.writeFileSync(path.join(root, 'source.txt'), 'unchanged\n');
const source = fs.readFileSync(path.join(root, 'source.txt'));
const run = mode => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', fixture, root, mode], { cwd: app, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let summary; let output = '';
  const timer = setTimeout(() => { child.kill(); reject(new Error('fixture timeout: ' + mode + '\n' + output)); }, 30000);
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  child.on('message', message => { summary = message; });
  child.on('error', error => { clearTimeout(timer); reject(error); });
  child.on('close', code => { clearTimeout(timer); if (code || !summary) reject(new Error(mode + ' fixture failed: ' + code + '\n' + output)); else resolve(summary); });
});
const stages = result => result.payload.stopFollowupFailures.map(item => item.stage);
function facts(summary) {
  assert.equal(summary.rejected, undefined);
  assert.equal(summary.result.exitCode, 6);
  assert.equal(summary.result.success, false);
  assert.equal(summary.result.payload.exitCode, 6);
  assert.equal(summary.result.payload.stopFailure.kind, 'git_stop_unconfirmed');
  assert.equal(summary.result.payload.stopFailure.operation, '状态');
  assert.equal(summary.result.payload.stopFailure.process_exited, false);
  assert.equal(summary.result.payload.failureKind, 'stop_unconfirmed');
  assert.equal(summary.fresh.exitCode, 0, JSON.stringify(summary));
  assert.equal(summary.fresh.stopFailure, undefined);
  assert.equal(summary.fresh.stopFollowupFailures, undefined);
  assert.ok(fs.readFileSync(path.join(root, 'source.txt')).equals(source));
  assert.equal(summary.invokes.includes('read_file'), false, '停止后同批工具不执行');
}
test('原生共享入口flush失败不覆盖停止事实，即使aborted仍exit6，原会话和checkpoint保留', async () => {
  const summary = await run('flush'); facts(summary);
  assert.equal(summary.fetchCalls, 1);
  assert.equal(summary.gitCalls, 1);
  assert.deepEqual(stages(summary.result), ['session_persistence']);
  assert.equal(summary.result.payload.stopPrimaryError, '原生共享入口停止未确认');
  assert.equal(summary.result.payload.checkpointId, 'fixture-checkpoint');
  assert.ok(summary.result.payload.session.messages.some(message => message.t === 'tools'));
  assert.match(summary.result.text, /原生存储收尾刷新失败/);
  assert.equal(summary.result.payload.stopResultEventDelivered, true);
  assert.equal(summary.resultCalls, 1);
  const event = summary.events.findLast(event => event.type === 'result');
  assert.deepEqual(event.payload.stopFailure, summary.result.payload.stopFailure);
  assert.deepEqual(event.payload.stopFollowupFailures, summary.result.payload.stopFollowupFailures);
});
test('原生终态事件抛错只尝试一次，完整载荷仍可返回，不丢原始停止事实', async () => {
  const summary = await run('terminal'); facts(summary);
  assert.deepEqual(stages(summary.result), ['result_event']);
  assert.equal(summary.resultCalls, 1);
  assert.equal(summary.result.payload.stopResultEventDelivered, false);
  assert.equal(summary.events.filter(event => event.type === 'result').length, 1);
});
test('原生error通知、flush与result通知叠加失败，记录完整且不重试执行', async () => {
  const summary = await run('both'); facts(summary);
  assert.equal(summary.fetchCalls, 1);
  assert.equal(summary.errorCalls, 1);
  assert.equal(summary.resultCalls, 1);
  assert.deepEqual(stages(summary.result), ['error_event', 'session_persistence', 'result_event']);
  assert.equal(summary.result.payload.stopResultEventDelivered, false);
});
test('原生终态回调先修改载荷再抛错，不能篡改返回事实、错误和退出码', async () => {
  const summary = await run('mutate'); facts(summary);
  assert.equal(summary.result.payload.stopPrimaryError, '原生共享入口停止未确认');
  assert.deepEqual(stages(summary.result), ['error_event', 'session_persistence', 'result_event']);
  assert.equal(summary.result.payload.success, false);
  assert.equal(summary.resultCalls, 1);
});
test('实际父子Agent分发停止上下文经原生flush和终态事件完整透传', async () => {
  const summary = await run('dispatch'); facts(summary);
  assert.equal(summary.fetchCalls, 2);
  assert.equal(summary.gitCalls, 1);
  assert.equal(summary.result.payload.stopContext.sourceTaskId, 'reader');
  assert.deepEqual(summary.result.payload.stopContext.tasks.map(item => [item.id, item.status]), [['reader', 'failed']]);
  assert.equal(summary.result.payload.stopContext.tasks[0].stopFailure.kind, 'git_stop_unconfirmed');
  assert.deepEqual(stages(summary.result), ['error_event', 'session_persistence', 'result_event']);
  assert.equal(summary.resultCalls, 1);
  const event = summary.events.findLast(event => event.type === 'result');
  assert.deepEqual(event.payload.stopContext, summary.result.payload.stopContext);
});
test('包装层直接收到已标记停止错误时优先取消，保留延期隔离位置和已有记录', async () => {
  const summary = await run('outer'); facts(summary);
  assert.equal(summary.fetchCalls, 0);
  assert.equal(summary.gitCalls, 0);
  assert.equal(summary.result.payload.stopPrimaryError, '外层原始停止错误');
  assert.equal(summary.result.payload.stopContext.tasks[0].isolationRecovery.id, 'retained-native');
  assert.equal(summary.result.payload.stopContext.tasks[0].isolationRecovery.cleanup, 'deferred');
  assert.deepEqual(stages(summary.result), ['tool_observer', 'result_event']);
  assert.equal(summary.resultCalls, 1);
});
test('没有取消信号的停止事实、没有onEvent的调用分别保持exit6及真实通知状态', async () => {
  for (const mode of ['uncancelled', 'no-event']) {
    const summary = await run(mode); facts(summary);
    assert.deepEqual(stages(summary.result), []);
    assert.equal(summary.result.payload.stopResultEventDelivered, mode === 'uncancelled');
  }
});
test('普通取消终态回调异常继续传播，不伪造停止事实保护', async () => {
  const summary = await run('ordinary');
  assert.match(summary.rejected, /result通知失败/);
  assert.equal(summary.result, undefined);
  assert.equal(summary.resultCalls, 1);
  assert.equal(summary.events.findLast(event => event.type === 'result').exitCode, 5);
  assert.equal(summary.events.findLast(event => event.type === 'result').payload, undefined, '普通终态事件形状保持');
  assert.equal(summary.fresh.exitCode, 0);
});
test('正常原生任务的终态事件形状保持，不附加停止载荷或交付标记', async () => {
  const summary = await run('success');
  assert.equal(summary.rejected, undefined);
  assert.equal(summary.result.success, true);
  assert.equal(summary.result.exitCode, 0);
  assert.equal(summary.resultCalls, 1);
  assert.equal(summary.result.payload.stopFailure, undefined);
  assert.equal(summary.result.payload.stopResultEventDelivered, undefined);
  const event = summary.events.findLast(event => event.type === 'result');
  assert.equal(event.success, true);
  assert.equal(event.exitCode, 0);
  assert.equal(event.payload, undefined);
  assert.equal(summary.fresh.exitCode, 0);
});
process.on('exit', () => console.log(`EVIDENCE isolated KV/module processes; real nativeHeadless/shared Agent path; host/SSE/stop/flush faults explicit; workspace retained ${root}`));
