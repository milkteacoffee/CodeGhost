import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

assert.ok(process.argv[2] && process.argv[3], '必须显式指定候选EXE和独立报告路径');
const binary = resolve(process.argv[2]);
const reportPath = resolve(process.argv[3]);
assert.ok(binary.toLowerCase().includes('.dgb-local'), '不读取或运行历史release包');
await mkdir(dirname(reportPath), { recursive: true });
const fixture = await mkdtemp(join(dirname(reportPath), 'native-references-'));
const workspace = join(fixture, 'workspace');
const profile = join(fixture, 'profile');
await mkdir(workspace); await mkdir(profile);
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(key)) delete env[key];
}
Object.assign(env, { PATH: '', LOCALAPPDATA: profile, APPDATA: join(profile, 'roaming'), USERPROFILE: profile,
  HOME: profile, CODEGHOST_HOME: profile, CODEGHOST_NODE: join(profile, 'absent-node.exe') });
const report = { binary, fixture, checks: [], boundary: '真实EXE/磁盘，空PATH、无外部Node；各inspect为独立进程，只验证引用合同/重启身份，不证明进程内命中、真实Provider、GUI或跨机能力' };
function inspect(request, root = workspace, expectedSuccess = true) {
  const child = spawnSync(binary, ['inspect', '--workspace', root], { cwd: fixture, env,
    encoding: 'utf8', input: JSON.stringify(request), windowsHide: true, timeout: 60_000, maxBuffer: 2_000_000 });
  if (child.error) throw child.error;
  assert.equal(child.status, expectedSuccess ? 0 : 2, child.stderr + child.stdout);
  const response = JSON.parse(child.stdout.trim());
  assert.equal(response.success, expectedSuccess);
  return expectedSuccess ? response.data : response.error;
}
const references = (symbol, limit = 20, root = workspace) => inspect({ operation: 'find_references', symbol, max_results: limit }, root);
try {
  report.sha256 = createHash('sha256').update(await readFile(binary)).digest('hex');
  const source = join(workspace, 'source.ts');
  const timestamp = new Date('2024-01-01T00:00:00Z');
  const original = 'export function alpha() {}\nalpha(); alpha();\n// alpha\nconst label = "alpha";\n';
  await writeFile(source, original); await utimes(source, timestamp, timestamp);
  const first = references(' alpha ', 1);
  assert.deepEqual([first.total, first.items.length, first.omitted], [3, 1, 2]);
  assert.equal(first.items[0].is_definition, true);
  assert.equal(first.items[0].confidence, 'syntactic');
  const repeated = references('alpha', 1);
  assert.deepEqual(repeated.items, first.items);
  assert.equal(repeated.index.changed_files, 0);
  assert.equal(references('alpha', 2).items.length, 2);
  assert.equal(references('ALPHA').total, 0);
  report.checks.push({ name: 'restarted-syntactic-pages-limits-case', total: 3, retained: 1, omitted: 2 });
  const before = await stat(source, { bigint: true });
  await writeFile(source, original.replaceAll('alpha', 'omega')); await utimes(source, timestamp, timestamp);
  const after = await stat(source, { bigint: true });
  assert.equal(after.size, before.size); assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(references('alpha').total, 0);
  assert.equal(references('omega').total, 3);
  report.checks.push({ name: 'same-size-same-mtime-external-edit', bytes: Number(after.size) });
  const prefix = 'local label = "' + '😀'.repeat(320) + '"; ';
  const luaLine = prefix + 'function delta() end; delta();';
  await writeFile(join(workspace, 'source.lua'), luaLine + '\r\n-- delta\r\n');
  const textual = references('delta');
  assert.equal(textual.total, 3);
  assert.ok(textual.items.every(item => item.confidence === 'textual'));
  const firstColumn = (prefix + 'function ').length + 1;
  assert.ok(textual.items.some(item => item.line === 1 && item.column === firstColumn && item.is_definition));
  for (const item of textual.items.filter(item => item.line === 1)) {
    assert.equal(item.preview, [...luaLine].slice(0, 300).join(''));
    assert.equal(item.preview_omitted_chars, [...luaLine].length - 300);
  }
  report.checks.push({ name: 'textual-unicode-definition-columns-and-explicit-preview-omission', total: textual.total });
  await writeFile(join(workspace, '.gitignore'), 'source.lua\n');
  assert.equal(references('delta').total, 0);
  const other = join(fixture, 'other'); await mkdir(other);
  await writeFile(join(other, 'other.ts'), 'const empty = 0;\n');
  assert.equal(references('omega', 20, other).total, 0);
  await writeFile(source, Buffer.from([0xff, 0xfe]));
  const invalid = references('omega');
  assert.equal(invalid.total, 0); assert.equal(invalid.index.scan.unreadable, 1);
  assert.match(inspect({ operation: 'find_references', symbol: '  ' }, workspace, false), /符号名称/);
  report.checks.push({ name: 'ignore-workspace-unreadable-and-invalid-query-boundaries' });
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = error.stack;
} finally {
  await writeFile(reportPath, JSON.stringify(report, null, 2));
}
assert.equal(report.ok, true, report.error);
console.log(JSON.stringify(report));
