import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, open, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { assembleCompletePackage, createZip, verifyZip } from './portable-complete-package.mjs';
import { fileHash, inventory, readLock, requiredRuntimeFiles, scanCompleteCandidate } from './portable-runtimes.mjs';

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'codeghost-complete-'));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}

async function runtimeFixture(root) {
  const lock = await readLock();
  for (const path of requiredRuntimeFiles) {
    const target = join(root, 'runtimes', path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, 'synthetic inventory fixture, not a usable runtime');
  }
  const files = (await inventory(join(root, 'runtimes'))).map(file => ({ ...file, path: 'runtimes/' + file.path }));
  await writeFile(join(root, 'portable-runtime.json'), JSON.stringify({ schemaVersion: 1, platform: lock.platform,
    components: lock.components.map(item => ({ id: item.id, version: item.version, sourceUrl: item.url, archiveSha256: item.sha256, license: item.license })), files }));
  await writeFile(join(root, 'vendor-security-review.json'), JSON.stringify({ findings: [], releaseAccepted: false }));
}

test('完整候选拒绝缺失来源、复用目标、无效 EXE 与错误基包身份', async () => fixture(async root => {
  const parent = join(root, '.dgb-local', 'frontend-candidates', 'build-fixture');
  const base = join(parent, 'package'), runtime = join(parent, 'runtime'), output = join(parent, 'complete');
  const source = { commit: 'a'.repeat(40), sha256: 'b'.repeat(64), files: 1 };
  await mkdir(base, { recursive: true });
  for (const invalid of [{ ...source, commit: 'not-a-commit' }, { ...source, sha256: 'not-a-hash' }, { ...source, files: 0 }]) {
    await assert.rejects(assembleCompletePackage(base, runtime, output, invalid), /source snapshot identity/);
  }
  await assert.rejects(assembleCompletePackage(base, runtime, base, source), /isolated/);
  await assert.rejects(assembleCompletePackage(base, runtime, runtime, source), /isolated/);
  await mkdir(output); await assert.rejects(assembleCompletePackage(base, runtime, output, source), /already exists/);
  await rm(output, { recursive: true });
  await runtimeFixture(runtime);
  const executable = join(base, 'CodeGhost.exe');
  await mkdir(executable); await assert.rejects(assembleCompletePackage(base, runtime, output, source), /size or identity/);
  await rm(executable, { recursive: true });
  await writeFile(executable, ''); await assert.rejects(assembleCompletePackage(base, runtime, output, source), /size or identity/);
  const handle = await open(executable, 'r+');
  try { await handle.truncate(58000001); } finally { await handle.close(); }
  await assert.rejects(assembleCompletePackage(base, runtime, output, source), /size or identity/);
  await writeFile(executable, 'not an executable');
  const identity = { releaseAccepted: false, nativeCliRuntime: true, sha256: await fileHash(executable),
    sourceCommit: source.commit, sourceSha256: source.sha256, sourceFiles: source.files };
  for (const changed of [{ releaseAccepted: true }, { nativeCliRuntime: false }, { sha256: '0'.repeat(64) },
    { sourceCommit: 'c'.repeat(40) }, { sourceSha256: 'd'.repeat(64) }, { sourceFiles: 2 }]) {
    await writeFile(join(base, 'candidate.json'), JSON.stringify({ ...identity, ...changed }));
    await assert.rejects(assembleCompletePackage(base, runtime, output, source), /source or acceptance invalid/);
  }
  await mkdir(join(base, 'resources'));
  await writeFile(join(base, 'candidate.json'), JSON.stringify(identity));
  await assert.rejects(assembleCompletePackage(base, runtime, output, source), /could not inspect/);
  const target = join(root, 'external-directory'); await mkdir(target); await rm(executable);
  await symlink(target, executable, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(assembleCompletePackage(base, runtime, output, source), /size or identity/);
}));

test('ZIP 写入失败不留下部分归档，读回拒绝数量、路径、大小和内容差异', async () => fixture(async root => {
  await writeFile(join(root, 'entry.txt'), 'actual archive content');
  const files = await inventory(root), archive = join(root, 'archive.zip');
  await createZip(root, archive, files);
  const bytes = await readFile(archive);
  assert.deepEqual(verifyZip(bytes, files), { files: 1, status: 'passed' });
  assert.throws(() => verifyZip(bytes, []), /entry count/);
  for (const changed of [{ path: 'wrong.txt' }, { bytes: 1 }, { sha256: '0'.repeat(64) }]) {
    assert.throws(() => verifyZip(bytes, [{ ...files[0], ...changed }]), /fingerprint/);
  }
  for (const invalid of [[{ ...files[0], path: '../escape' }], [{ ...files[0], sha256: '0'.repeat(64) }]]) {
    const failed = join(root, 'failed.zip');
    await assert.rejects(createZip(root, failed, invalid), /unsafe|changed/);
    await assert.rejects(readFile(failed), /ENOENT/);
  }
  await assert.rejects(createZip(root, join(root, 'collision.zip'), [files[0], files[0]]), /collision/);
  await assert.rejects(createZip(root, join(root, 'occupied.zip'), Array(20001).fill(files[0])), /count/);
}));

test('应用凭据命中和供应链审查格式错误不会被第三方隔离策略豁免', async () => fixture(async root => {
  await runtimeFixture(root);
  assert.equal((await scanCompleteCandidate(root)).status, 'independent-review-required');
  await writeFile(join(root, 'vendor-security-review.json'), JSON.stringify({ findings: [], releaseAccepted: true }));
  await assert.rejects(scanCompleteCandidate(root), /review record missing/);
  await writeFile(join(root, 'vendor-security-review.json'), JSON.stringify({ findings: null, releaseAccepted: false }));
  await assert.rejects(scanCompleteCandidate(root), /review record missing/);
  await writeFile(join(root, 'application.js'), "const key='sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnop';");
  await assert.rejects(scanCompleteCandidate(root), /credential scan blocked/);
}));
