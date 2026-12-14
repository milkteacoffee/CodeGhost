import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

assert.ok(process.argv[2] && process.argv[3], 'Explicit candidate EXE and unique report required');
const binary = resolve(process.argv[2]);
const reportPath = resolve(process.argv[3]);
assert.ok(binary.toLowerCase().includes('.dgb-local'), 'Do not run the historical release EXE');
await mkdir(dirname(reportPath), { recursive: true });
const fixture = await mkdtemp(join(dirname(reportPath), 'native-code-search-'));
const workspace = join(fixture, 'workspace');
const profile = join(fixture, 'profile');
await mkdir(workspace); await mkdir(profile);
const environment = { ...process.env };
for (const name of Object.keys(environment)) {
  if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(name)) delete environment[name];
}
Object.assign(environment, { PATH: '', LOCALAPPDATA: profile, APPDATA: join(profile, 'roaming'),
  USERPROFILE: profile, HOME: profile, CODEGHOST_HOME: profile,
  CODEGHOST_NODE: join(profile, 'absent-node.exe') });
const digest = data => createHash('sha256').update(data).digest('hex');
const report = { binary, fixture, checks: [], processes: [],
  boundary: 'Real EXE and disk, each inspect in a separate process, empty PATH, no external Node or Provider configuration. Does not prove in-process dropped notifications, GUI, Provider billing, or another host.' };
function inspect(request, root = workspace, success = true) {
  const result = spawnSync(binary, ['inspect', '--workspace', root], { cwd: fixture, env: environment,
    input: JSON.stringify(request), encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 2_000_000 });
  if (result.error) throw result.error;
  report.processes.push({ request, exitCode: result.status, stdoutSha256: digest(result.stdout), stderr: result.stderr });
  assert.equal(result.status, success ? 0 : 2, result.stderr + result.stdout);
  const response = JSON.parse(result.stdout.trim());
  assert.equal(response.success, success);
  return success ? response.data : response.error;
}
const search = (query, extras = {}, root = workspace) => inspect({ operation: 'search_code', query, limit: 10, ...extras }, root);
try {
  report.exeSha256 = digest(await readFile(binary));
  const source = join(workspace, 'auth.ts');
  const original = 'export function cedarKey() {}\n';
  const replacement = 'export function quartzId() {}\n';
  const timestamp = new Date('2024-01-01T00:00:00Z');
  await writeFile(source, original); await utimes(source, timestamp, timestamp);
  const fast = search('cedarKey');
  assert.equal(fast.total, 1);
  assert.match(fast.note, /快速模式依赖文件监听/);
  const explicitFast = search('cedarKey', { refresh: false });
  assert.match(explicitFast.note, /未报告的新增、删除或忽略变化可能尚未纳入/);
  const checked = search('cedarKey', { refresh: true });
  assert.match(checked.note, /本次已完整扫描允许范围内的源文件内容/);
  assert.match(checked.note, /索引SHA-256/);
  assert.match(checked.note, /不是多文件原子快照/);
  const snapshotPath = join(workspace, '.codeghost/index/code-v1/sources.json');
  const beforeSnapshot = await readFile(snapshotPath);
  const repeated = search('cedarKey', { refresh: true });
  assert.deepEqual(repeated.items, checked.items);
  assert.equal(repeated.index.snapshot_revision, checked.index.snapshot_revision);
  assert.deepEqual(await readFile(snapshotPath), beforeSnapshot);
  report.checks.push({ name: 'default-explicit-fast-full-refresh-and-stable-restart', total: repeated.total });

  const before = await stat(source, { bigint: true });
  await writeFile(source, replacement); await utimes(source, timestamp, timestamp);
  const after = await stat(source, { bigint: true });
  assert.equal(before.size, after.size); assert.equal(before.mtimeNs, after.mtimeNs);
  assert.equal(search('cedarKey', { refresh: true }).total, 0);
  const updated = search('quartzId', { refresh: true });
  assert.equal(updated.total, 1);
  assert.match(updated.items[0].snippet, /quartzId/);
  const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
  assert.equal(snapshot.sources['auth.ts'].content_sha256, digest(await readFile(source)));
  report.checks.push({ name: 'same-size-same-mtime-content-refresh-and-persisted-fingerprint', mtimeNs: after.mtimeNs.toString() });

  await mkdir(join(workspace, 'src')); await mkdir(join(workspace, 'lib'));
  for (const name of ['one', 'two', 'three']) await writeFile(join(workspace, 'src', name + '.ts'), 'const heliotrope = 1;\n');
  const limited = search('heliotrope', { refresh: true, path_prefix: 'src', limit: 1 });
  assert.deepEqual([limited.total, limited.items.length, limited.omitted], [3, 1, 2]);
  await writeFile(join(workspace, '.gitignore'), 'src/three.ts\n');
  assert.equal(search('heliotrope', { refresh: true, path_prefix: 'src' }).total, 2);
  await rename(join(workspace, 'src/two.ts'), join(workspace, 'lib/two.ts'));
  assert.equal(search('heliotrope', { refresh: true, path_prefix: 'src' }).total, 1);
  assert.equal(search('heliotrope', { refresh: true, path_prefix: 'lib' }).total, 1);
  await unlink(join(workspace, 'lib/two.ts'));
  assert.equal(search('heliotrope', { refresh: true, path_prefix: 'lib' }).total, 0);
  report.checks.push({ name: 'new-deleted-renamed-ignored-membership-with-exact-omissions' });

  await writeFile(source, Buffer.alloc(Buffer.byteLength(replacement), 255));
  await utimes(source, timestamp, timestamp);
  const unreadable = search('quartzId', { refresh: true });
  assert.equal(unreadable.total, 0);
  assert.equal(unreadable.index.scan.unreadable, 1);
  assert.ok(unreadable.index.warnings.length > 0);
  report.checks.push({ name: 'invalid-utf8-removes-old-terms-and-discloses-incomplete-scan' });

  for (const refresh of [null, 'true', 1]) {
    inspect({ operation: 'search_code', query: 'heliotrope', refresh }, workspace, false);
  }
  inspect({ operation: 'search_code', query: 'heliotrope', path_prefix: '../', refresh: true }, workspace, false);
  inspect({ operation: 'search_code', query: '', refresh: true }, workspace, false);
  report.checks.push({ name: 'invalid-refresh-prefix-and-query-fail-closed' });

  const other = join(fixture, 'other-workspace'); await mkdir(other);
  await writeFile(join(other, 'other.ts'), 'const marigold = 1;\n');
  assert.equal(search('heliotrope', { refresh: true }, other).total, 0);
  assert.equal(search('marigold', { refresh: true }, other).total, 1);
  report.checks.push({ name: 'independent-workspace-identity' });
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = String(error.stack ?? error);
  throw error;
} finally {
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed: report.passed, checks: report.checks.length, processes: report.processes.length, reportPath }));
}
