import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-verification-observation-'));
let sequence = 0;
after(() => {
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  fs.rmSync(root, { recursive: true, force: true });
});
function fixture(mode) {
  const workspace = path.join(root, 'run-' + ++sequence);
  fs.mkdirSync(workspace);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL(
      './fixtures/verification-observation-agent.mjs', import.meta.url)), workspace, mode], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env: process.env,
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let output = ''; let summary;
    const timer = setTimeout(() => { child.kill(); reject(new Error('Actual command fixture timed out')); }, 120000);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('message', message => { summary = message; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code || !summary) reject(new Error(output || 'Missing actual command evidence'));
      else {
        console.log('COMMAND_EVIDENCE ' + JSON.stringify({ mode, commands: summary.commands,
          planningFailed: summary.planningFailed, text: summary.text,
          errors: summary.events.filter(event => !event.output.success).map(event => ({ name: event.name, error: event.output.error })),
          native: summary.nativeResults.map(result => ({ success: result.success, exit_code: result.exit_code,
            workspace_changes: result.workspace_changes })), verification: summary.verification, outcome: summary.outcome }));
        resolve(summary);
      }
    });
  });
}

for (const mode of ['missing', 'invalid', 'incomplete', 'contradictory']) {
  test('批准计划的实际命令缺' + mode + '观察不能绕过验证门', async () => {
    const row = await fixture('plan-' + mode);
    assert.equal(row.commands, 1);
    assert.equal(row.nativeResults[0].exit_code, 0);
    assert.equal(row.verification.status, 'not-run');
    assert.equal(row.plan.steps[0].s, 'doing');
    assert.match(row.plan.steps[0].failureReason, /工作区变化观察/);
    assert.equal(row.pendingReasonSent, true);
    assert.ok(row.plan.steps[0].evidenceRefs.some(item => item.tool === 'acceptance:command' && item.status === 'failed'));
    assert.equal(row.outcome.incomplete, true);
    assert.equal(row.projection.status, 'pending');
    const event = row.events.find(item => item.name === 'exec_command');
    assert.equal(event.output.success, false);
    assert.equal(event.output.result.success, true);
    assert.match(event.output.error, /工作区变化观察/);
  });
}

test('检查点创建失败时不覆盖原文件，不得声称已完成', async () => {
  const row = await fixture('checkpoint-failed');
  assert.match(row.events.find(item => item.name === 'write_file').output.error, /检查点创建失败/);
  assert.equal(row.events.find(item => item.name === 'write_file').output.success, false);
  assert.equal(row.source, 'export const sum = (left, right) => left - right;\n');
  assert.equal(row.outcome.incomplete, true);
  assert.notEqual(row.projection.status, 'done');
});
test('批准计划的真实完整零变化检查仍可独立验收通过', async () => {
  const row = await fixture('plan-valid');
  assert.equal(row.commands, 1);
  assert.equal(row.nativeResults[0].exit_code, 0);
  assert.equal(row.nativeResults[0].workspace_changes.total, 0);
  assert.equal(row.plan.steps[0].s, 'done');
  assert.equal(row.verification.status, 'passed');
  assert.equal(row.projection.status, 'done');
});


for (const mode of ['missing', 'invalid', 'incomplete', 'contradictory']) {
  test('实际命令成功但' + mode + '工作区观察时不可标绿或机械重跑', async () => {
    const row = await fixture(mode);
    assert.equal(row.commands, 1);
    assert.equal(row.nativeResults[0].exit_code, 0);
    assert.equal(row.nativeResults[0].workspace_changes.complete, true);
    assert.equal(row.nativeResults[0].workspace_changes.total, 0);
    assert.equal(row.verification?.status, 'not-run');
    assert.equal(row.verification?.exitCode, 0);
    assert.ok(row.verification.diagnosticPreview.some(line => line.includes('工作区变化观察')));
    assert.equal(row.outcome.incomplete, true);
    assert.equal(row.projection.status, 'pending');
    assert.equal(row.pendingReasonSent, true);
    console.log('EVIDENCE ' + JSON.stringify({ mode, commands: row.commands,
      nativeExit: row.nativeResults[0].exit_code, verification: row.verification.status, projection: row.projection.status }));
  });
}

test('实际完整成功命令与零变化观察可以通过', async () => {
  const row = await fixture('valid');
  assert.equal(row.commands, 1);
  assert.equal(row.nativeResults[0].workspace_changes.complete, true);
  assert.equal(row.verification.status, 'passed');
  assert.equal(row.projection.status, 'done');
  assert.equal(row.outcome.incomplete, false);
});

test('实际断言失败即使缺工作区观察也保留失败，而非变成缺证据通过', async () => {
  const row = await fixture('nonzero-without-observation');
  assert.equal(row.commands, 1);
  assert.equal(row.nativeResults[0].exit_code, 1);
  assert.match(row.nativeResults[0].stderr, /AssertionError/);
  assert.equal(row.verification.status, 'failed');
  assert.equal(row.projection.status, 'pending', '沿用指令黄灯合同，不能把验证失败投影为完成');
  assert.equal(row.projection.badge[0], 'warning');
  assert.equal(row.projection.lastVerification.status, 'failed');
  assert.match(row.projection.meta, /验证失败/);
  assert.doesNotMatch(row.projection.badge[1], /已完成|已回复/);
});

test('实际验证期间改动源码，退出0也必须重新验证', async () => {
  const row = await fixture('changed');
  assert.equal(row.commands, 1);
  assert.equal(row.nativeResults[0].exit_code, 0);
  assert.ok(row.nativeResults[0].workspace_changes.paths.includes('sum.mjs'));
  assert.equal(row.verification.status, 'not-run');
  assert.equal(row.projection.status, 'pending');
});

test('已通过后普通命令缺观察会撤销旧通过，不把未知变化说成已交付', async () => {
  const row = await fixture('ordinary-after-pass');
  assert.equal(row.commands, 2);
  assert.equal(row.nativeResults[0].workspace_changes.total, 0);
  assert.equal(row.verification.status, 'not-run');
  assert.equal(row.outcome.incomplete, true);
});

test('普通命令的矛盾回执撤销通过，且不能伪造文件交付', async () => {
  const row = await fixture('ordinary-invalid-after-pass');
  assert.equal(row.commands, 2);
  assert.equal(row.nativeResults[1].workspace_changes.total, 0);
  assert.equal(row.verification.status, 'not-run');
  assert.equal(row.projection.status, 'pending');
  assert.deepEqual(row.delivery.changedPaths, ['sum.mjs']);
  assert.match(row.verification.diagnosticPreview[0], /工作区变化观察/);
});

test('真实失败修复复验保持1到0，并且只有新完整结果才通过', async () => {
  const row = await fixture('repair');
  assert.equal(row.commands, 2);
  assert.deepEqual(row.nativeResults.map(result => result.exit_code), [1, 0]);
  assert.equal(row.verification.status, 'passed');
  assert.equal(row.verification.attempts, 2);
  assert.match(row.source, /left \+ right/);
  assert.equal(row.projection.status, 'done');
});

test('明确重新核对后真实观察恢复可通过，不被本轮能力阻断永久卡住', async () => {
  const row = await fixture('observation-recovers');
  assert.equal(row.commands, 2);
  assert.ok(row.events.some(event => event.name === 'read_file'));
  assert.equal(row.verification.status, 'passed');
  assert.equal(row.verification.attempts, 2);
});

for (const mode of ['cancelled', 'output-incomplete']) {
  test('显式' + mode + '故障保留既有未通过边界', async () => {
    const row = await fixture(mode);
    assert.equal(row.commands, 1);
    assert.notEqual(row.verification.status, 'passed');
    assert.equal(row.outcome.incomplete, true);
  });
}
