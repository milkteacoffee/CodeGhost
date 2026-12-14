import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = path.join(root, 'tools/watch-release-build.ps1');
const base = path.join(root, '.dgb-local/build-watch-20261127');
const commit = 'a'.repeat(40);
await mkdir(base, { recursive: true });
const ps = value => "'" + value.replaceAll("'", "''") + "'";
async function fixture(body) {
  const dir = await mkdtemp(path.join(base, 'case-'));
  const worker = path.join(dir, 'worker.ps1');
  await writeFile(worker, body);
  await writeFile(path.join(dir, 'build-authorization.json'), JSON.stringify({ approved: true, kind: 'user-explicit',
    automaticExtensions: true, sourceCommit: commit, cumulativeBudgetMs: 60000, message: 'isolated test only' }));
  return { dir, worker };
}
function run(f, extra = []) {
  return new Promise((resolve, reject) => {
    const options = new Map([['-WorkerScript', f.worker], ['-EvidenceDirectory', f.dir], ['-WorkDirectory', root],
      ['-SourceCommit', commit], ['-InitialBudgetSeconds', '60'], ['-ExtensionSeconds', '20'],
      ['-MaximumBudgetSeconds', '120'], ['-InactivitySeconds', '30'], ['-PollSeconds', '1']]);
    for (let i = 0; i < extra.length; i += 2) options.set(extra[i], extra[i + 1]);
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
      ...[...options].flat()], { windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.once('error', reject); child.once('close', code => resolve({ code, stdout, stderr }));
  });
}
const report = async f => JSON.parse(await readFile(path.join(f.dir, 'windows-result.json'), 'utf8'));

test('完整记录成功与既有耗时，失败退出码不被监测器改成成功', async () => {
  const success = await fixture('Write-Output "worker-ok"\nexit 0\n');
  const ok = await run(success, ['-CarriedSeconds', '12', '-PreparationSeconds', '3']);
  assert.equal(ok.code, 0, ok.stderr);
  const result = await report(success);
  assert.equal(result.completedInBudget, true); assert.ok(result.seconds >= 15); assert.equal(result.reason, 'completed');
  assert.match(await readFile(path.join(success.dir, 'windows.stdout.log'), 'utf8'), /worker-ok/);
  const failure = await fixture('Write-Error "synthetic-failure" -ErrorAction Continue\nexit 7\n');
  assert.equal((await run(failure)).code, 7);
  assert.equal((await report(failure)).completedInBudget, false);
  assert.equal((await report(failure)).reason, 'worker-error');
});

test('有进展时自动续时，并保留前次累计时间', async () => {
  const f = await fixture('1..8 | ForEach-Object { Write-Output $_; Start-Sleep -Seconds 1 }\n');
  const result = await run(f, ['-CarriedSeconds', '52']);
  assert.equal(result.code, 0, result.stderr);
  const r = await report(f); assert.equal(r.carriedSeconds, 52); assert.ok(r.seconds >= 60);
  assert.ok(r.automaticExtensions.length >= 1); assert.equal(r.budgetMs, 80000); assert.equal(r.completedInBudget, true);
  const auth = JSON.parse(await readFile(path.join(f.dir, 'build-authorization.json'), 'utf8'));
  assert.equal(auth.cumulativeBudgetMs, r.budgetMs);
});

test('达到累计保护上限停止自身进程树，重试不得清零', async () => {
  const f = await fixture('Start-Sleep -Seconds 60\n');
  const result = await run(f, ['-CarriedSeconds', '52', '-MaximumBudgetSeconds', '60']);
  assert.equal(result.code, 124, result.stderr);
  const r = await report(f); assert.equal(r.reason, 'maximum-cumulative-time'); assert.ok(r.seconds >= 55);
  const rejected = await run(f); assert.notEqual(rejected.code, 0); assert.match(rejected.stderr, /carry all prior elapsed time/);
  assert.equal((await report(f)).seconds, r.seconds);
});

test('无活动只终止构建树及其子进程，独立进程保持存活', async t => {
  const f = await fixture('');
  const nested = path.join(f.dir, 'nested.ps1'), childPid = path.join(f.dir, 'child.pid');
  await writeFile(nested, 'Start-Sleep -Seconds 120\n');
  await writeFile(f.worker, `$p=Start-Process powershell.exe -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',${ps(nested)}) -WindowStyle Hidden -PassThru\n$p.Id | Set-Content -LiteralPath ${ps(childPid)}\n$p.WaitForExit()\n`);
  const sentinel = spawn('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 120'], { windowsHide: true, stdio: 'ignore' });
  t.after(() => sentinel.kill());
  const result = await run(f); assert.equal(result.code, 124, result.stderr);
  assert.equal((await report(f)).reason, 'inactive-process-tree');
  assert.equal(sentinel.exitCode, null);
  const nestedPid = Number((await readFile(childPid, 'utf8')).replace(/^\uFEFF/, '').trim());
  assert.throws(() => process.kill(nestedPid, 0));
});
