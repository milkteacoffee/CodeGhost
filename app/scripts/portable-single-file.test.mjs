import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { createZip } from './portable-complete-package.mjs';
import { inspectPortableLauncherPe, prepareSingleFilePayload, validatePayloadFiles, verifySingleFileDescriptor } from './portable-single-file.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const root = await mkdtemp(join(tmpdir(), 'codeghost-single-file-test-'));

test('launcher manifest keeps user-level privileges and per-monitor font rendering', async () => {
  const manifest = await readFile(new URL('../portable-launcher/launcher.manifest', import.meta.url), 'utf8');
  assert.match(manifest, /requestedExecutionLevel level="asInvoker" uiAccess="false"/);
  assert.match(manifest, /<dpiAware xmlns="http:\/\/schemas.microsoft.com\/SMI\/2005\/WindowsSettings">true\/pm<\/dpiAware>/);
  assert.match(manifest, /<dpiAwareness xmlns="http:\/\/schemas.microsoft.com\/SMI\/2016\/WindowsSettings">PerMonitorV2, PerMonitor<\/dpiAwareness>/);
  assert.match(manifest, /<longPathAware[^>]*>true<\/longPathAware>/);
});

test('launcher PE rejects extra VC installers, delayed external DLLs, wrong architecture and malformed tables', () => {
  const bytes = Buffer.alloc(1024);
  bytes.write('MZ'); bytes.writeUInt32LE(64, 0x3c); bytes.writeUInt32LE(0x4550, 64);
  bytes.writeUInt16LE(0x8664, 68); bytes.writeUInt16LE(1, 70); bytes.writeUInt16LE(240, 84);
  const optional = 88, section = optional + 240;
  bytes.writeUInt16LE(0x20b, optional); bytes.writeUInt16LE(2, optional + 68);
  bytes.writeUInt32LE(16, optional + 108);
  bytes.writeUInt32LE(4096, optional + 120); bytes.writeUInt32LE(40, optional + 124);
  bytes.writeUInt32LE(512, section + 8); bytes.writeUInt32LE(4096, section + 12);
  bytes.writeUInt32LE(512, section + 16); bytes.writeUInt32LE(512, section + 20);
  bytes.writeUInt32LE(4192, 524); bytes.write('KERNEL32.dll\0', 608);
  assert.deepEqual(inspectPortableLauncherPe(bytes).imports, ['kernel32.dll']);
  for (const name of ['VCRUNTIME140.dll', 'MSVCP140.dll', 'helper.dll']) {
    const invalid = Buffer.from(bytes); invalid.fill(0, 608, 640); invalid.write(name, 608);
    assert.throws(() => inspectPortableLauncherPe(invalid), /external DLL/);
  }
  const delayed = Buffer.from(bytes);
  delayed.writeUInt32LE(4224, optional + 112 + 13 * 8);
  delayed.writeUInt32LE(64, optional + 116 + 13 * 8);
  delayed.writeUInt32LE(1, 640); delayed.writeUInt32LE(4320, 644); delayed.write('VCRUNTIME140.dll\0', 736);
  assert.throws(() => inspectPortableLauncherPe(delayed), /external DLL/);
  for (const [at, value] of [[68, 0x14c], [optional + 68, 3], [optional + 124, 20]]) {
    const invalid = Buffer.from(bytes); invalid.writeUInt16LE(value, at);
    assert.throws(() => inspectPortableLauncherPe(invalid));
  }
  assert.throws(() => inspectPortableLauncherPe(Buffer.alloc(4)));
});
let sequence = 0;
test.after(async () => {
  assert.equal(dirname(resolve(root)), resolve(tmpdir()));
  assert.match(basename(root), /^codeghost-single-file-test-/);
  await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const folder = join(root, String(sequence++));
  const tree = join(folder, 'tree'), complete = join(folder, 'complete');
  await mkdir(join(tree, 'CodeGhost', 'runtimes', 'node'), { recursive: true });
  await mkdir(complete);
  const content = { 'CodeGhost/CodeGhost.exe': Buffer.from('MZfixture'),
    'CodeGhost/portable-runtime.json': Buffer.from('{"schemaVersion":2}'),
    'CodeGhost/runtimes/node/node.exe': Buffer.from('MZnode') };
  const files = [];
  for (const [path, bytes] of Object.entries(content)) {
    await writeFile(join(tree, path), bytes);
    files.push({ path, bytes: bytes.length, sha256: hash(bytes) });
  }
  const archive = await createZip(tree, join(complete, 'CodeGhost-windows-x64.zip'), files);
  const candidate = { status: 'candidate-built', releaseAccepted: false, profile: 'windows-system', webviewMode: 'system-evergreen',
    source: { commit: 'a'.repeat(40), sha256: 'b'.repeat(64), files: 3 },
    archive: { path: 'CodeGhost-windows-x64.zip', ...archive }, zipVerification: { status: 'passed', files: 3 },
    executableSha256: files[0].sha256, runtimeManifestSha256: files[1].sha256 };
  await writeFile(join(complete, 'candidate.json'), JSON.stringify(candidate));
  return { folder, complete, candidate };
}

test('standard ZIP becomes identified embedded payload without executing its application', async () => {
  const input = await fixture();
  const prepared = await prepareSingleFilePayload(input.complete, join(input.folder, 'payload'));
  const manifest = JSON.parse(await readFile(prepared.manifest, 'utf8'));
  assert.equal(manifest.files.length, 3);
  assert.equal(manifest.files[0].path, 'CodeGhost.exe');
  assert.deepEqual(manifest.innerSource, input.candidate.source);
  assert.equal(manifest.archiveSha256, input.candidate.archive.sha256);
  assert.equal(hash(await readFile(prepared.archive)), input.candidate.archive.sha256);
  assert.equal(prepared.releaseAccepted, false);
  await assert.rejects(prepareSingleFilePayload(input.complete, prepared.directory), /EEXIST/);
});

test('build refuses offline, accepted, mismatched source, size, ZIP, and native identities', async () => {
  const mutations = [candidate => { candidate.profile = 'offline'; }, candidate => { candidate.releaseAccepted = true; },
    candidate => { candidate.source.commit = 'invalid'; }, candidate => { candidate.source.files = 0; },
    candidate => { candidate.archive.bytes++; }, candidate => { candidate.archive.sha256 = '0'.repeat(64); },
    candidate => { candidate.archive.path = '../outside.zip'; }, candidate => { candidate.executableSha256 = 'f'.repeat(64); },
    candidate => { candidate.runtimeManifestSha256 = 'f'.repeat(64); }, candidate => { candidate.zipVerification.files++; }];
  for (const mutate of mutations) {
    const input = await fixture();
    mutate(input.candidate);
    await writeFile(join(input.complete, 'candidate.json'), JSON.stringify(input.candidate));
    await assert.rejects(prepareSingleFilePayload(input.complete, join(input.folder, 'blocked')));
  }
});

test('file list rejects traversal, Windows aliases, case conflicts and expansion limits', () => {
  const files = [{ path: 'CodeGhost.exe', bytes: 2, sha256: 'a'.repeat(64) },
    { path: 'portable-runtime.json', bytes: 2, sha256: 'b'.repeat(64) },
    { path: 'runtimes/node/node.exe', bytes: 2, sha256: 'c'.repeat(64) }];
  validatePayloadFiles(files, files[0].sha256);
  validatePayloadFiles([...files, { ...files[0], path: '使用说明.txt' }], files[0].sha256);
  for (const path of ['../escape', 'C:/escape', 'NUL.txt', 'COM¹.txt', 'a\u0085b', 'ending.', 'a\\b']) {
    assert.throws(() => validatePayloadFiles([...files, { ...files[0], path }], files[0].sha256));
  }
  assert.throws(() => validatePayloadFiles([...files, { ...files[0], path: 'codeghost.EXE' }], files[0].sha256));
  assert.throws(() => validatePayloadFiles([...files, { ...files[0], path: 'runtimes' }], files[0].sha256));
  assert.throws(() => validatePayloadFiles(files.map(file => ({ ...file, bytes: 200_000_001 })), files[0].sha256));
  assert.throws(() => validatePayloadFiles(files.slice(0, 2), files[0].sha256));
  assert.throws(() => validatePayloadFiles([], files[0].sha256));
});

test('native descriptor binds payload and both source identities independently of JSON key order', () => {
  const manifest = { profile: 'windows-system', archiveSha256: 'a'.repeat(64), archiveBytes: 123,
    files: [{ path: 'CodeGhost.exe' }], innerSource: { commit: 'b'.repeat(40), sha256: 'c'.repeat(64), files: 4 } };
  const descriptor = { artifactKind: 'portable-self-extracting-exe', profile: manifest.profile,
    embeddedArchiveSha256: manifest.archiveSha256, embeddedArchiveBytes: manifest.archiveBytes,
    files: 1, desktopLaunched: false, releaseAccepted: false,
    innerSource: { files: 4, sha256: manifest.innerSource.sha256, commit: manifest.innerSource.commit } };
  verifySingleFileDescriptor(descriptor, manifest);
  for (const field of ['artifactKind', 'profile', 'embeddedArchiveSha256', 'embeddedArchiveBytes', 'files', 'desktopLaunched', 'releaseAccepted', 'innerSource']) {
    assert.throws(() => verifySingleFileDescriptor({ ...descriptor, [field]: null }, manifest));
  }
});
