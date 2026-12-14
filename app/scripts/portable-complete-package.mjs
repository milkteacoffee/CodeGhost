import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { portableRuntimeIdentity } from './portable-runtime-identity.mjs';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { crc32, fileHash, inventory, readLock, safePath, scanCompleteCandidate, verifyRuntimeDirectory, zipEntries, zipPayload } from './portable-runtimes.mjs';
import { portableInstructions, profileForSchema, verifyPortableDescriptor } from './portable-windows-profile.mjs';
import { mapBuildFiles } from './portable-build-work.mjs';

export async function createZip(root, output, files, limit = 700000000) {
  if (files.length > 20000 || new Set(files.map(file => file.path.toLowerCase())).size !== files.length) throw new Error('ZIP input count or case collision');
  const handle = await open(output, 'wx');
  let offset = 0, complete = false;
  const central = [];
  const append = async bytes => {
    if (offset + bytes.length > limit) throw new Error('complete ZIP exceeds archive safety limit');
    let written = 0;
    while (written < bytes.length) {
      const result = await handle.write(bytes, written, bytes.length - written);
      if (!result.bytesWritten) throw new Error('incomplete ZIP write');
      written += result.bytesWritten;
    }
    offset += bytes.length;
  };
  try {
    for (const file of files) {
      if (!safePath(file.path)) throw new Error('unsafe ZIP input path');
      const bytes = await readFile(join(root, file.path));
      if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('ZIP input changed during assembly');
      const compressed = deflateRawSync(bytes, { level: 6 });
      const name = Buffer.from(file.path), checksum = crc32(bytes), start = offset;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
      local.writeUInt16LE(33, 12); local.writeUInt32LE(checksum, 14); local.writeUInt32LE(compressed.length, 18);
      local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
      await append(local); await append(name); await append(compressed);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x800, 8);
      entry.writeUInt16LE(8, 10); entry.writeUInt16LE(33, 14); entry.writeUInt32LE(checksum, 16);
      entry.writeUInt32LE(compressed.length, 20); entry.writeUInt32LE(bytes.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(start, 42);
      central.push(Buffer.concat([entry, name]));
    }
    const start = offset;
    for (const entry of central) await append(entry);
    const footer = Buffer.alloc(22);
    footer.writeUInt32LE(0x06054b50); footer.writeUInt16LE(files.length, 8); footer.writeUInt16LE(files.length, 10);
    footer.writeUInt32LE(offset - start, 12); footer.writeUInt32LE(start, 16);
    await append(footer);
    const sha256 = await fileHash(output);
    complete = true;
    return { bytes: offset, sha256 };
  } finally { await handle.close(); if (!complete) await rm(output, { force: true }); }
}

export function verifyZip(bytes, files) {
  const entries = zipEntries(bytes);
  if (entries.length !== files.length) throw new Error('complete ZIP entry count mismatch');
  for (let index = 0; index < files.length; index++) {
    const entry = entries[index], expected = files[index];
    if (entry.directory || entry.path !== expected.path || entry.bytes !== expected.bytes
      || createHash('sha256').update(zipPayload(bytes, entry)).digest('hex') !== expected.sha256) {
      throw new Error('complete ZIP content fingerprint mismatch');
    }
  }
  return { files: entries.length, status: 'passed' };
}

export async function copyTree(source, destination) {
  const files = await inventory(source);
  await mapBuildFiles(files, async file => {
    const target = join(destination, file.path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(source, file.path), target);
    if (await fileHash(target) !== file.sha256) throw new Error('package copy fingerprint mismatch');
  });
}

export async function assembleCompletePackage(base, runtimeRoot, output, source) {
  const candidate = resolve(base), runtime = resolve(runtimeRoot), destination = resolve(output);
  const candidateParent = dirname(candidate);
  if (relative(candidateParent, runtime).split(sep).length !== 1 || dirname(destination) !== candidateParent
    || candidate === destination || runtime === destination || !candidateParent.includes(sep + '.dgb-local' + sep)) throw new Error('complete candidates must share one isolated local build directory');
  if (!/^[a-f0-9]{40}$/.test(source.commit) || !/^[a-f0-9]{64}$/i.test(source.sha256) || !Number.isInteger(source.files) || source.files < 1) throw new Error('complete candidate requires source snapshot identity');
  try { await lstat(destination); throw new Error('complete candidate already exists'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const lock = await readLock();
  const runtimeBefore = await verifyRuntimeDirectory(runtime);
  const profile = profileForSchema(runtimeBefore.schemaVersion);
  const runtimeInputFiles = await inventory(runtime);
  const executable = join(candidate, 'CodeGhost.exe');
  const metadata = await lstat(executable);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > lock.exeBudgetBytes || metadata.size < 1) throw new Error('CodeGhost executable size or identity invalid');
  const executableHash = await fileHash(executable);
  const baseInfo = JSON.parse((await readFile(join(candidate, 'candidate.json'), 'utf8')).replace(/^\uFEFF/, ''));
  if (baseInfo.releaseAccepted !== false || baseInfo.nativeCliRuntime !== true || baseInfo.sha256?.toLowerCase() !== executableHash
    || baseInfo.sourceCommit !== source.commit || baseInfo.sourceSha256 !== source.sha256 || baseInfo.sourceFiles !== source.files) {
    throw new Error('base candidate hash, source or acceptance invalid');
  }
  const resourceRoot = join(candidate, 'resources'), resourcesBefore = await inventory(resourceRoot);
  const descriptorResult = spawnSync(executable, ['--portable-runtime-info'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (descriptorResult.error || descriptorResult.status !== 0) throw new Error('could not inspect current executable runtime anchor');
  const descriptor = JSON.parse(descriptorResult.stdout.trim());
  verifyPortableDescriptor(descriptor, runtimeBefore, lock.platform);
  const staging = await mkdtemp(join(candidateParent, '.complete-stage-'));
  try {
    const packageRoot = join(staging, 'CodeGhost');
    await mkdir(packageRoot);
    await copyFile(executable, join(packageRoot, 'CodeGhost.exe'));
    await copyTree(resourceRoot, join(packageRoot, 'resources'));
    await copyTree(runtime, packageRoot);
    const identityResult = spawnSync(join(packageRoot, 'CodeGhost.exe'), ['ide', 'info'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (identityResult.error || identityResult.status !== 0) throw new Error('could not inspect assembled executable CLI identity');
    const runtimeInfo = portableRuntimeIdentity(JSON.parse(identityResult.stdout.trim()));
    await writeFile(join(packageRoot, '使用说明.txt'), portableInstructions(profile), { flag: 'wx' });
    const security = await scanCompleteCandidate(packageRoot);
    const files = await inventory(packageRoot);
    await writeFile(join(packageRoot, 'download-manifest.json'), JSON.stringify({ schemaVersion: 1, status: 'candidate-built', releaseAccepted: false,
      source, platform: lock.platform, profile: profile.name, webviewMode: profile.webviewMode, supportedWindows: ['10', '11'], executable: { path: 'CodeGhost.exe', bytes: metadata.size, sha256: executableHash },
      runtimeManifestSha256: runtimeBefore.sha256, security, files }) + '\n', { flag: 'wx' });
    const archiveFiles = (await inventory(staging)).filter(file => file.path.startsWith('CodeGhost/'));
    const archiveName = 'CodeGhost-windows-x64.zip';
    const archive = await createZip(staging, join(staging, archiveName), archiveFiles, lock.archiveBudgetBytes);
    const zipVerification = verifyZip(await readFile(join(staging, archiveName)), archiveFiles);
    if (await fileHash(executable) !== executableHash || (await verifyRuntimeDirectory(runtime)).sha256 !== runtimeBefore.sha256
      || JSON.stringify(await inventory(runtime)) !== JSON.stringify(runtimeInputFiles)
      || JSON.stringify(await inventory(resourceRoot)) !== JSON.stringify(resourcesBefore)
      || JSON.stringify(await inventory(join(packageRoot, 'resources'))) !== JSON.stringify(resourcesBefore)) {
      throw new Error('complete inputs changed during ZIP assembly');
    }
    await writeFile(join(staging, 'candidate.json'), JSON.stringify({ schemaVersion: 1, status: 'candidate-built', releaseAccepted: false, source, runtimeInfo, profile: profile.name, webviewMode: profile.webviewMode,
      archive: { path: archiveName, ...archive }, zipVerification, executableSha256: executableHash, runtimeManifestSha256: runtimeBefore.sha256,
      independentAcceptance: { credentials: 'not_run', trustedBuild: 'not_run', security: 'not_run', desktop: 'not_run', noviceProject: 'not_run', publication: 'not_run' } }, null, 2) + '\n', { flag: 'wx' });
    await rename(staging, destination);
    return { directory: destination, archive: join(destination, archiveName), ...archive, releaseAccepted: false };
  } finally {
    if (dirname(staging) !== candidateParent || !staging.startsWith(join(candidateParent, '.complete-stage-'))) throw new Error('unsafe complete candidate cleanup');
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [base, runtime, output, commit, sha256, count, ...extra] = process.argv.slice(2);
    if (!count || extra.length) throw new Error('usage: base-candidate runtime-candidate new-complete-candidate source-commit source-sha256 source-files');
    process.stdout.write(JSON.stringify(await assembleCompletePackage(base, runtime, output, { commit, sha256, files: Number(count) })) + '\n');
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
