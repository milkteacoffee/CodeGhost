import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-continuation-evidence-'));
let sequence = 0;
after(() => {
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  fs.rmSync(root, { recursive: true, force: true });
});
function fixture(mode, entry = 'agent') {
  const workspace = path.join(root, 'run-' + ++sequence);
  fs.mkdirSync(workspace);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL(
      './fixtures/verification-observation-agent.mjs', import.meta.url)), workspace, 'session-' + mode, entry], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env: process.env,
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let output = '';
    let summary;
    const timer = setTimeout(() => { child.kill(); reject(new Error('Actual session command fixture timed out')); }, 120000);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('message', message => { summary = message; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code || !summary) reject(new Error(output || 'Missing actual session command evidence'));
      else {
        console.log('SESSION_EVIDENCE ' + JSON.stringify(summary));
        resolve(summary);
      }
    });
  });
}

for (const mode of ['missing', 'invalid', 'incomplete', 'contradictory', 'changed',
  'ordinary-after-pass', 'ordinary-invalid-after-pass']) {
  test('有会话的实际Agent不能通过续做状态绕过' + mode + '观察门', async () => {
    const row = await fixture(mode);
    assert.equal(row.verification.status, 'not-run');
    assert.equal(row.continuationState.verification.status, 'not-run');
    assert.equal(row.continuationStates.at(-1).verification.status, 'not-run');
    assert.ok(row.verification.diagnosticPreview.some(line => line.includes('工作区变化观察')));
    assert.equal(row.projection.status, 'pending');
    assert.equal(row.outcome.incomplete, true);
    assert.deepEqual(row.completionHooks, []);
    assert.ok(row.nativeResults.every(result => result.exit_code === 0));
    assert.equal(row.commands, mode.startsWith('ordinary-') ? 2 : 1);
  });
}
for (const mode of ['valid', 'repair', 'observation-recovers']) {
  test('有会话的实际Agent完整证据恢复后可完成：' + mode, async () => {
    const row = await fixture(mode);
    assert.equal(row.verification.status, 'passed');
    assert.equal(row.continuationState.verification.status, 'passed');
    assert.equal(row.projection.status, 'done');
    assert.equal(row.outcome.incomplete, false);
    assert.deepEqual(row.completionHooks, ['task_complete']);
    if (mode === 'repair') assert.deepEqual(row.nativeResults.map(result => result.exit_code), [1, 0]);
    if (mode === 'observation-recovers') {
      assert.ok(row.continuationStates.some(state => state.verification?.status === 'not-run'));
    }
  });
}
for (const mode of ['plan-missing', 'plan-valid']) {
  test('带会话的批准计划保留独立验收状态：' + mode, async () => {
    const row = await fixture(mode);
    const passed = mode === 'plan-valid';
    assert.equal(row.commands, 1);
    assert.equal(row.nativeResults[0].exit_code, 0);
    assert.equal(row.verification.status, passed ? 'passed' : 'not-run');
    assert.equal(row.continuationState.verification.status, passed ? 'passed' : 'not-run');
    assert.equal(row.outcome.incomplete, !passed);
    assert.equal(row.plan.steps[0].s, passed ? 'done' : 'doing');
    assert.equal(row.completionHooks.length, passed ? 1 : 0);
  });
}
for (const mode of ['missing', 'ordinary-after-pass', 'valid', 'repair']) {
  test('实际Headless链路的退出码与已保存会话遵守观察门：' + mode, async () => {
    const row = await fixture(mode, 'headless');
    const passed = ['valid', 'repair'].includes(mode);
    assert.equal(row.nativeResults.length, mode === 'repair' ? 2 : mode.startsWith('ordinary-') ? 2 : 1);
    assert.equal(row.headless.exitCode, passed ? 0 : 1);
    assert.equal(row.headless.success, passed);
    assert.equal(row.headless.verification.status, passed ? 'passed' : 'not-run');
    assert.equal(row.headless.session.lastVerification.status, passed ? 'passed' : 'not-run');
    assert.equal(row.headless.session.continuationState.verification.status, passed ? 'passed' : 'not-run');
    assert.equal(row.headless.session.status, passed ? 'done' : 'pending');
    assert.deepEqual(row.headless.persistedSession, row.headless.session, '通过注入宿主保存回调写入临时JSON后实际读回');
    assert.equal(row.completionHooks.length, passed ? 1 : 0);
  });
}
