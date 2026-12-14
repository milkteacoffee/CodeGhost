import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const probe = dirname(fileURLToPath(import.meta.url));
const repo = resolve(probe, '../..');
const output = resolve(repo, '.dgb-local', `runtime-probe-${Date.now()}`);
mkdirSync(output, { recursive: true });
const invoke = (file, args) => execFileSync(file, args, { cwd: repo, windowsHide: true, encoding: 'utf8', timeout: 180000 });
const cargo = ['build', '--locked', '--release', '--manifest-path', resolve(probe, 'Cargo.toml')];
const binary = resolve(probe, 'target/release', process.platform === 'win32' ? 'codeghost-runtime-probe.exe' : 'codeghost-runtime-probe');
invoke('cargo', [...cargo, '--no-default-features']);
const baseline = statSync(binary).size;
copyFileSync(binary, resolve(output, 'baseline.exe'));
invoke('cargo', cargo);
const embedded = statSync(binary).size;
invoke(process.execPath, [resolve(repo, 'app/scripts/build-headless-core.mjs')]);
const reports = Array.from({ length: 3 }, () => JSON.parse(invoke(binary, [resolve(repo, '.dgb-local/headless-core.js')])));
for (const report of reports) {
  assert.equal(report.invoke, true);
  assert.equal(report.promise, true);
  assert.equal(report.rejectedPromise, true);
  assert.equal(report.secureCrypto, true);
  assert.equal(report.sharedCoreLoad?.executeHeadless, 'function');
  assert.equal(report.sharedCoreLoad?.requestAndReadOnlyContract, true);
  assert.ok(report.sseChunks >= 2);
  assert.match(report.stack, /eval_script:2:/);
  assert.equal(report.externalRequests, 0);
}
assert.ok(embedded - baseline <= 8_000_000, '原型增量超出 8 MB 门槛');
copyFileSync(binary, resolve(output, 'quickjs.exe'));
const result = { status: 'prototype_passed', baselineBytes: baseline, embeddedBytes: embedded,
  incrementBytes: embedded - baseline, sha256: createHash('sha256').update(readFileSync(binary)).digest('hex'),
  rust: invoke('rustc', ['--version']).trim(), reports,
  boundary: '独立原型同参数对照；不是完整产品包或无 Node 跨机验收，不代表任务 L 完成。' };
writeFileSync(resolve(output, 'report.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, output }, null, 2));
