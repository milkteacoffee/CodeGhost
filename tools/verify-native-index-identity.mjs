import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

assert.ok(process.argv[2] && process.argv[3], '必须显式指定候选EXE和本批报告路径');
const binary = resolve(process.argv[2]);
const reportPath = resolve(process.argv[3]);
const baseline = process.argv[4] === '--baseline';
assert.ok(binary.toLowerCase().includes('.dgb-local'), '不读取或运行历史release包');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const report = { binary, baseline, checks: [], boundary: '真实EXE与隔离文件系统；空PATH，无外部Node、模型配置或Provider请求；不是GUI、付费模型或跨机验收' };
await mkdir(dirname(reportPath), { recursive: true });
const fixture = await mkdtemp(join(dirname(reportPath), 'native-index-'));
const workspace = join(fixture, 'workspace');
const profile = join(fixture, 'profile');
await mkdir(workspace); await mkdir(profile);
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(key)) delete env[key];
}
Object.assign(env, { PATH: '', LOCALAPPDATA: profile, APPDATA: join(profile, 'roaming'), USERPROFILE: profile,
  HOME: profile, CODEGHOST_HOME: profile, CODEGHOST_NODE: join(profile, 'absent-node.exe') });
const inspect = (request, root = workspace) => {
  const child = spawnSync(binary, ['inspect', '--workspace', root], {
    cwd: fixture, env, encoding: 'utf8', input: JSON.stringify(request), windowsHide: true,
    timeout: 60_000, maxBuffer: 2_000_000,
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr + child.stdout);
  const response = JSON.parse(child.stdout.trim());
  assert.equal(response.success, true, JSON.stringify(response));
  return response.data;
};
const symbols = query => inspect({ operation: 'search_symbols', query, max_results: 10 });
const calls = symbol => inspect({ operation: 'call_hierarchy', symbol, direction: 'outgoing', max_depth: 1, limit: 10 });
const search = query => inspect({ operation: 'search_code', query, path_prefix: '', limit: 10 });
const timestamp = new Date('2024-01-01T00:00:00.000Z');
const source = join(workspace, 'auth.ts');
const snapshotPath = join(workspace, '.codeghost', 'index', 'code-v1', 'sources.json');
async function rewrite(content) {
  const before = await stat(source, { bigint: true });
  await writeFile(source, content);
  await utimes(source, timestamp, timestamp);
  const after = await stat(source, { bigint: true });
  assert.equal(after.size, before.size); assert.equal(after.mtimeNs, before.mtimeNs);
  report.checks.push({ name: 'same-size-same-mtime', bytes: Number(after.size), mtimeNs: after.mtimeNs.toString() });
}
try {
  report.exeSha256 = sha256(await readFile(binary));
  await writeFile(source, 'export function alpha() { return first(); }\n');
  await utimes(source, timestamp, timestamp);
  assert.equal(inspect({ operation: 'refresh' }).files, 1);
  assert.equal(symbols('alpha').total, 1);
  assert.equal(calls('alpha').edges[0].callee, 'first');
  await rewrite('export function bravo() { return other(); }\n');
  const refreshed = inspect({ operation: 'refresh' });
  const observed = { changed: refreshed.changed_files, oldSymbols: symbols('alpha').total,
    newSymbols: symbols('bravo').total, oldTerms: search('alpha').total, newTerms: search('bravo').total,
    oldEdges: calls('alpha').total_edges, newEdges: calls('bravo').total_edges };
  report.checks.push({ name: 'persisted-refresh-and-restart', observed });
  if (baseline) {
    assert.deepEqual(observed, { changed: 0, oldSymbols: 0, newSymbols: 1, oldTerms: 1, newTerms: 0, oldEdges: 0, newEdges: 1 });
    report.staleReproduced = true;
  } else {
    assert.deepEqual(observed, { changed: 1, oldSymbols: 0, newSymbols: 1, oldTerms: 0, newTerms: 1, oldEdges: 0, newEdges: 1 });
    assert.equal(calls('bravo').edges[0].callee, 'other');
    const stableSnapshot = await readFile(snapshotPath);
    const stableRevision = refreshed.snapshot_revision;
    const stable = inspect({ operation: 'refresh' });
    assert.equal(stable.changed_files, 0); assert.equal(stable.snapshot_revision, stableRevision);
    assert.deepEqual(await readFile(snapshotPath), stableSnapshot);
    report.checks.push({ name: 'stable-snapshot-not-rewritten', revision: stableRevision });
    const oldSnapshot = JSON.parse(stableSnapshot);
    oldSnapshot.version = 1;
    for (const stamp of Object.values(oldSnapshot.sources)) delete stamp.content_sha256;
    await writeFile(snapshotPath, JSON.stringify(oldSnapshot));
    assert.equal(inspect({ operation: 'refresh' }).changed_files, 1);
    const migrated = JSON.parse(await readFile(snapshotPath));
    assert.equal(migrated.version, 2);
    assert.equal(migrated.sources['auth.ts'].content_sha256, sha256(await readFile(source)));
    report.checks.push({ name: 'legacy-snapshot-rebuilt-with-content-sha256' });
    const secondWorkspace = join(fixture, 'other-workspace'); await mkdir(secondWorkspace);
    await writeFile(join(secondWorkspace, 'auth.ts'), 'export function isolated() {}\n');
    assert.equal(inspect({ operation: 'search_symbols', query: 'bravo' }, secondWorkspace).total, 0);
    assert.equal(inspect({ operation: 'search_symbols', query: 'isolated' }, secondWorkspace).total, 1);
    await mkdir(join(workspace, 'ignored')); await writeFile(join(workspace, '.gitignore'), 'ignored/\n');
    await writeFile(join(workspace, 'ignored', 'private.ts'), 'export function hidden() {}\n');
    assert.equal(symbols('hidden').total, 0);
    report.checks.push({ name: 'workspace-isolation-and-gitignore' });
    await rewrite(Buffer.alloc((await readFile(source)).length, 255));
    const invalid = inspect({ operation: 'refresh' });
    assert.equal(invalid.scan.unreadable, 1); assert.equal(invalid.files, 0);
    assert.equal(symbols('bravo').total, 0); assert.equal(search('bravo').total, 0);
    report.checks.push({ name: 'invalid-utf8-removes-old-index', unreadable: invalid.scan.unreadable });
  }
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = error.stack;
} finally {
  report.fixture = fixture;
  await writeFile(reportPath, JSON.stringify(report, null, 2));
}
assert.equal(report.ok, true, report.error);
console.log(JSON.stringify(report));
