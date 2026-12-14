import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-plan-agent-'));
after(() => {
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  fs.rmSync(root, { recursive: true, force: true });
});

function run(mode) {
  const workspace = path.join(root, mode);
  fs.mkdirSync(workspace);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL(
      './fixtures/plan-safety-agent.mjs', import.meta.url)), workspace, mode], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env: process.env, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let output = ''; let summary;
    const timer = setTimeout(() => { child.kill(); reject(new Error('计划原生闭环超时')); }, 120000);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('message', message => { summary = message; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code || !summary) reject(new Error(output || '缺少计划原生证据'));
      else { console.log('PLAN_EVIDENCE ' + JSON.stringify(summary)); resolve(summary); }
    });
  });
}

test('未批准计划时只读，不保存文件、不准备或启动命令', async () => {
  const row = await run('decline-plan');
  assert.equal(row.failure, undefined);
  assert.equal(row.source, undefined);
  assert.equal(row.fetches, 1);
  assert.equal(row.native.some(item => ['guarded_task_edit', 'prepare_command', 'exec_command'].includes(item.command)), false);
  assert.match(row.text, /取消/);
});

for (const mode of ['reject', 'timeout']) {
  test('独立验收未获准后保留已写文件且不启动命令：' + mode, async () => {
    const row = await run(mode);
    assert.equal(row.failure, undefined);
    assert.equal(row.rejectedCalls, 1);
    assert.deepEqual(row.native.filter(item => item.command === 'prepare_command').map(item => item.mode), ['autoedit']);
    assert.equal(row.fetches, 4);
    assert.equal(row.source, 'export const sum = (left, right) => left + right;\n');
    assert.equal(row.native.filter(item => item.command === 'guarded_task_edit').length, 1);
    assert.equal(row.native.filter(item => item.command === 'exec_command').length, 0);
    assert.notEqual(row.plan.steps[0].s, 'done');
    assert.equal(row.outcome.incomplete, true);
    assert.match(row.text, mode === 'timeout' ? /超时/ : /拒绝/);
  });
}

for (const mode of ['success', 'repair']) {
  test('批准计划实际保护写入及独立验证：' + mode, async () => {
    const row = await run(mode);
    assert.equal(row.source, 'export const sum = (left, right) => left + right;\n');
    assert.equal(row.plan.steps[0].s, 'done');
    assert.equal(row.verification.status, 'passed');
    assert.equal(row.projection.status, 'done');
    assert.equal(row.outcome.incomplete, false);
    assert.deepEqual(row.delivery.changedPaths, ['sum.mjs']);
    assert.deepEqual(row.delivery.createdPaths, ['sum.mjs']);
    const edits = row.native.filter(item => item.command === 'guarded_task_edit');
    assert.equal(edits.length, 1);
    assert.ok(edits.every(item => item.result.workspaceIdentity && !item.error));
    const checks = row.native.filter(item => item.command === 'exec_command');
    assert.ok(checks.some(item => item.result.exit_code === 0 && item.result.workspace_changes.complete));
    if (mode === 'repair') {
      assert.ok(checks.some(item => item.result.exit_code !== 0));
      assert.equal(row.failureReturned, true);
      assert.ok(row.events.some(item => item.name === 'replace_text' && item.output.success && item.output.changed));
      assert.match(row.plan.safety.blockedReason, /未隔离/);
    }
  });
}

test('批准计划遇到真实外部修改后阻断，不覆盖也不盲重试', async () => {
  const row = await run('conflict');
  assert.equal(row.source, 'External edit must not be overwritten\n');
  assert.equal(row.native.filter(item => item.command === 'guarded_task_edit').length, 0);
  assert.equal(row.native.filter(item => item.command === 'exec_command').length, 0);
  assert.ok(row.native.some(item => item.command === 'verify_task_snapshot' && /冲突/.test(item.error)));
  assert.notEqual(row.plan.steps[0].s, 'done');
  assert.match(row.failure, /快照冲突/);
  assert.equal(row.outcome, undefined);
  assert.equal(row.projection, undefined);
});
