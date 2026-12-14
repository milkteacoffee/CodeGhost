import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { portableRuntimeIdentity } from './portable-runtime-identity.mjs';
import { fileHash, safePath, zipEntries, zipPayload } from './portable-runtimes.mjs';

export const MAX_SINGLE_EXE_BYTES = 80_000_000;
const MAX_EXPANDED_BYTES = 600_000_000;
const MAX_FILE_BYTES = 200_000_000;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hashPattern = /^[a-f0-9]{64}$/;

export function inspectPortableLauncherPe(bytes) {
  const nt = bytes.readUInt32LE(0x3c);
  const optional = nt + 24;
  const optionalBytes = bytes.readUInt16LE(nt + 20);
  const sectionCount = bytes.readUInt16LE(nt + 6);
  if (bytes.toString('ascii', 0, 2) !== 'MZ' || bytes.readUInt32LE(nt) !== 0x4550
    || bytes.readUInt16LE(nt + 4) !== 0x8664 || bytes.readUInt16LE(optional) !== 0x20b
    || optionalBytes < 240 || bytes.readUInt16LE(optional + 68) !== 2
    || sectionCount < 1 || sectionCount > 96 || bytes.readUInt32LE(optional + 108) < 14) {
    throw new Error('single-file launcher must be a Windows x64 GUI PE');
  }
  const sections = Array.from({ length: sectionCount }, (_, index) => {
    const at = optional + optionalBytes + index * 40;
    return { rva: bytes.readUInt32LE(at + 12), raw: bytes.readUInt32LE(at + 20),
      size: Math.max(bytes.readUInt32LE(at + 8), bytes.readUInt32LE(at + 16)) };
  });
  const offset = rva => {
    const section = sections.find(value => rva >= value.rva && rva < value.rva + value.size);
    if (!section) throw new Error('single-file launcher PE import is outside sections');
    return rva - section.rva + section.raw;
  };
  const imports = new Set();
  for (const [directory, stride, nameField] of [[1, 20, 12], [13, 32, 4]]) {
    const directoryAt = optional + 112 + directory * 8;
    const rva = bytes.readUInt32LE(directoryAt), size = bytes.readUInt32LE(directoryAt + 4);
    if (!rva && !size) continue;
    if (!rva || size < stride || size > 1_000_000) throw new Error('invalid single-file launcher import table');
    const start = offset(rva);
    let terminated = false;
    for (let at = start; at + stride <= start + size; at += stride) {
      const descriptor = bytes.subarray(at, at + stride);
      if (descriptor.length !== stride) throw new Error('truncated single-file launcher import table');
      if (descriptor.every(value => value === 0)) { terminated = true; break; }
      if (directory === 13 && bytes.readUInt32LE(at) !== 1) throw new Error('unsupported launcher delay-import encoding');
      const nameAt = offset(bytes.readUInt32LE(at + nameField));
      const end = bytes.indexOf(0, nameAt);
      if (end < nameAt || end - nameAt > 255) throw new Error('invalid launcher DLL name');
      imports.add(bytes.toString('ascii', nameAt, end).toLowerCase());
    }
    if (!terminated) throw new Error('unterminated launcher import table');
  }
  const system = new Set(['advapi32.dll', 'bcrypt.dll', 'bcryptprimitives.dll', 'combase.dll',
    'gdi32.dll', 'kernel32.dll', 'ntdll.dll', 'ole32.dll', 'shell32.dll', 'shlwapi.dll',
    'ucrtbase.dll', 'user32.dll', 'userenv.dll']);
  for (const name of imports) {
    if (!system.has(name) && !/^api-ms-win-[a-z0-9-]+\.dll$/.test(name)) {
      throw new Error(`single-file launcher requires an external DLL: ${name}`);
    }
  }
  if (!imports.size) throw new Error('single-file launcher has no Windows imports');
  return { machine: 'windows-x64', subsystem: 'windows-gui', imports: [...imports].sort() };
}

async function regularFile(path) {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error('single-file input is not a regular file');
  return metadata;
}

export function validatePayloadFiles(files, executableSha256) {
  if (!files.length || files.length > 20_000 || new Set(files.map(file => file.path.toLowerCase())).size !== files.length) {
    throw new Error('single-file payload file count or collision');
  }
  let total = 0;
  for (const file of files) {
    if (!safePath(file.path) || /[\x80-\x9f]/.test(file.path) || Buffer.byteLength(file.path, 'utf8') > 240 || !Number.isSafeInteger(file.bytes)
      || file.bytes < 0 || file.bytes > MAX_FILE_BYTES || !hashPattern.test(file.sha256)) {
      throw new Error('unsafe single-file payload path, size or hash');
    }
    total += file.bytes;
  }
  const names = new Set(files.map(file => file.path.toLowerCase()));
  for (const file of files) {
    const parts = file.path.toLowerCase().split('/');
    while (parts.length > 1) {
      parts.pop();
      if (names.has(parts.join('/'))) throw new Error('single-file payload file-directory collision');
    }
  }
  if (total > MAX_EXPANDED_BYTES || files.find(file => file.path === 'CodeGhost.exe')?.sha256 !== executableSha256
    || !names.has('portable-runtime.json') || !names.has('runtimes/node/node.exe')) {
    throw new Error('single-file payload incomplete or too large');
  }
}

export async function prepareSingleFilePayload(completeDirectory, destination) {
  const sourceRoot = resolve(completeDirectory), output = resolve(destination);
  await regularFile(join(sourceRoot, 'candidate.json'));
  const candidate = JSON.parse((await readFile(join(sourceRoot, 'candidate.json'), 'utf8')).replace(/^\uFEFF/, ''));
  if (candidate.status !== 'candidate-built' || candidate.releaseAccepted !== false || candidate.profile !== 'windows-system'
    || candidate.webviewMode !== 'system-evergreen' || candidate.archive?.path !== 'CodeGhost-windows-x64.zip'
    || !hashPattern.test(candidate.archive.sha256) || !hashPattern.test(candidate.executableSha256)
    || !/^[a-f0-9]{40}$/i.test(candidate.source?.commit ?? '') || !/^[a-f0-9]{64}$/i.test(candidate.source?.sha256 ?? '')
    || !Number.isSafeInteger(candidate.source?.files) || candidate.source.files <= 0) {
    throw new Error('single-file build requires an identified Windows standard ZIP candidate');
  }
  const archivePath = join(sourceRoot, candidate.archive.path);
  const metadata = await regularFile(archivePath);
  if (metadata.size > MAX_SINGLE_EXE_BYTES || metadata.size !== candidate.archive.bytes) throw new Error('single-file payload size mismatch');
  const archive = await readFile(archivePath);
  if (sha256(archive) !== candidate.archive.sha256) throw new Error('single-file payload SHA mismatch');
  const entries = zipEntries(archive);
  const files = entries.map(entry => {
    if (entry.directory || !entry.path.startsWith('CodeGhost/')) throw new Error('invalid single-file payload root');
    const content = zipPayload(archive, entry);
    return { path: entry.path.slice('CodeGhost/'.length), bytes: content.length, sha256: sha256(content) };
  });
  validatePayloadFiles(files, candidate.executableSha256);
  if (entries.length !== candidate.zipVerification?.files || candidate.zipVerification?.status !== 'passed') {
    throw new Error('single-file payload inventory mismatch');
  }
  const runtimeIndex = files.findIndex(file => file.path === 'portable-runtime.json');
  const runtime = JSON.parse(zipPayload(archive, entries[runtimeIndex]).toString('utf8'));
  if (runtime.schemaVersion !== 2 || files[runtimeIndex].sha256 !== candidate.runtimeManifestSha256) {
    throw new Error('single-file runtime manifest identity mismatch');
  }
  const manifest = { schemaVersion: 1, platform: 'windows-x64', profile: 'windows-system',
    ...(candidate.runtimeInfo ? { runtimeInfo: portableRuntimeIdentity(candidate.runtimeInfo) } : {}),
    archiveSha256: candidate.archive.sha256, archiveBytes: archive.length,
    innerExecutableSha256: candidate.executableSha256, innerSource: candidate.source, releaseAccepted: false, files };
  await mkdir(output);
  await writeFile(join(output, 'payload.zip'), archive, { flag: 'wx' });
  await writeFile(join(output, 'payload.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  if (await fileHash(archivePath) !== candidate.archive.sha256) throw new Error('single-file source ZIP changed during preparation');
  return { directory: output, archive: join(output, 'payload.zip'), manifest: join(output, 'payload.json'),
    files: files.length, archiveSha256: candidate.archive.sha256, releaseAccepted: false };
}

export function verifySingleFileDescriptor(descriptor, manifest) {
  if (descriptor.artifactKind !== 'portable-self-extracting-exe' || descriptor.profile !== manifest.profile
    || descriptor.embeddedArchiveSha256 !== manifest.archiveSha256 || descriptor.embeddedArchiveBytes !== manifest.archiveBytes
    || descriptor.files !== manifest.files.length || descriptor.desktopLaunched !== false || descriptor.releaseAccepted !== false
    || descriptor.innerSource?.commit !== manifest.innerSource.commit || descriptor.innerSource?.sha256 !== manifest.innerSource.sha256
    || descriptor.innerSource?.files !== manifest.innerSource.files) {
    throw new Error('compiled single-file executable and payload are from different builds');
  }
}

export async function finishSingleFileCandidate(executable, manifestPath, destination, launcherSource) {
  const metadata = await regularFile(executable);
  if (metadata.size <= 0 || metadata.size > MAX_SINGLE_EXE_BYTES) throw new Error('single-file EXE exceeds approved 80 MB limit');
  const launcherDependencies = inspectPortableLauncherPe(await readFile(executable));
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const result = spawnSync(executable, ['--portable-launcher-info'], {
    encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1_000_000,
  });
  if (result.error || result.status !== 0) throw new Error('compiled single-file launcher inspection failed');
  verifySingleFileDescriptor(JSON.parse(result.stdout.trim()), manifest);
  const output = resolve(destination);
  await mkdir(output);
  const target = join(output, 'CodeGhost.exe');
  await copyFile(executable, target);
  const fingerprint = await fileHash(target);
  if (fingerprint !== await fileHash(executable)) throw new Error('single-file executable copy changed');
  const candidate = { schemaVersion: 1, status: 'candidate-built', releaseAccepted: false,
    artifactKind: 'portable-self-extracting-exe', profile: manifest.profile, webviewMode: 'system-evergreen',
    executable: { path: 'CodeGhost.exe', bytes: metadata.size, sha256: fingerprint },
    embeddedArchive: { bytes: manifest.archiveBytes, sha256: manifest.archiveSha256, files: manifest.files.length },
    innerExecutableSha256: manifest.innerExecutableSha256, innerSource: manifest.innerSource, launcherSource, launcherDependencies,
    independentAcceptance: { credentials: 'not_run', trustedBuild: 'not_run', security: 'not_run', desktop: 'not_run', noviceProject: 'not_run', publication: 'not_run' } };
  await writeFile(join(output, 'candidate.json'), JSON.stringify(candidate, null, 2) + '\n', { flag: 'wx' });
  return { directory: output, executable: target, bytes: metadata.size, sha256: fingerprint, releaseAccepted: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [command, ...args] = process.argv.slice(2);
    let result;
    if (command === 'prepare' && args.length === 2) result = await prepareSingleFilePayload(...args);
    else if (command === 'finish' && args.length === 6) {
      result = await finishSingleFileCandidate(...args.slice(0, 3), { commit: args[3], sha256: args[4], files: Number(args[5]) });
    } else throw new Error('usage: prepare complete-candidate new-payload | finish built-exe manifest new-candidate source-commit source-hash source-files');
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
