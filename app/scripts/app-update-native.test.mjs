import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFile, copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

const binary = process.env.CODEGHOST_UPDATE_FIXTURE_EXE;
assert.ok(binary && isAbsolute(binary), '必须显式提供本轮新建的更新夹具EXE，不能读取旧正式包');
const source = await readFile(binary);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const output = resolve(process.env.CODEGHOST_UPDATE_TEST_OUTPUT ?? '../.dgb-local/about-update-20261102/native-process-' + Date.now());
assert.ok(output.includes('.dgb-local'), '证据和独立进程必须在工作区本地测试目录');
await mkdir(output, { recursive: true });
const report = { scope: '真实独立Windows进程、合成PE程序；非正式Tauri更新签收', binary, binarySha256: hash(source), checks: [] };
async function waitFor(path) {
  const started = Date.now();
  while (Date.now() - started < 15000) { try { return await readFile(path); } catch { await new Promise(resolveWait => setTimeout(resolveWait, 25)); } }
  throw new Error('等待独立助手结果超时：' + path);
}
for (const mode of ['success', 'cancel', 'tamper', 'launch-failure']) {
  const directory = join(output, mode); await mkdir(join(directory, 'update'), { recursive: true });
  const target = join(directory, '原始名称 中文 空格.exe'); const packagePath = join(directory, 'update', 'package.exe');
  await copyFile(binary, target);
  if (mode === 'launch-failure') await writeFile(packagePath, 'MZinvalid-fixture-new');
  else { await copyFile(binary, packagePath); await appendFile(packagePath, Buffer.from('new-version-fixture-overlay')); }
  if (mode === 'cancel' || mode === 'tamper') await writeFile(join(directory, mode), mode);
  const child = spawn(target, ['--fixture-origin'], { cwd: directory, env: { ...process.env, CODEGHOST_UPDATE_FIXTURE_ROOT: directory }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = ''; child.stderr.on('data', bytes => { stderr += bytes; });
  const timer = setTimeout(() => child.kill(), 20000);
  const exitCode = await new Promise((resolveExit, reject) => { child.once('error', reject); child.once('exit', resolveExit); }); clearTimeout(timer);
  if (mode === 'tamper') {
    assert.equal(exitCode, 2, stderr); assert.equal(hash(await readFile(target)), hash(source));
    await assert.rejects(stat(join(directory, 'new-version-started'))); report.checks.push({ mode, exitCode, originalPreserved: true }); continue;
  }
  assert.equal(exitCode, 0, stderr);
  const result = JSON.parse((await waitFor(join(directory, 'update', 'result.json'))).toString());
  assert.equal((await readFile(join(directory, 'old-version-was-not-replaced-before-exit'))).toString(), 'verified');
  if (mode === 'success') {
    assert.equal(result.outcome, 'updated'); await waitFor(join(directory, 'new-version-started'));
    assert.notEqual(hash(await readFile(target)), hash(source)); await assert.rejects(stat(packagePath));
  } else {
    assert.equal(result.outcome, 'failed'); assert.equal(hash(await readFile(target)), hash(source));
    await assert.rejects(stat(join(directory, 'new-version-started')));
  }
  assert.equal(hash(await readFile(join(directory, 'update', 'helper.exe'))), hash(source));
  report.checks.push({ mode, exitCode, result, replacementWaitedForExit: true, backupPreserved: true });
}
report.status = 'passed'; await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, ...report }, null, 2));
