import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_ENTRIES = 10000;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_EXECUTABLE_BYTES = 58000000;
const HASH_TIMEOUT_MS = 30000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/i;
const RUNTIME_PREFIX = 'resources/app/';
const RUNTIME_MANIFEST = RUNTIME_PREFIX + 'portable-runtime-manifest.json';

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function validateRelativePath(value) {
  requireCondition(typeof value === 'string' && value.length > 0, 'invalid relative artifact path');
  const segments = value.split('/');
  requireCondition(segments.every(segment => segment && segment !== '.' && segment !== '..'
    && !/[<>:"\\|?*\u0000-\u001f]/.test(segment) && !/[. ]$/.test(segment)
    && !/^\.env(?:\.|$)/i.test(segment)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)), 'unsafe artifact path');
}

function validatePackagePath(path) {
  validateRelativePath(path);
  requireCondition(path === 'CodeGhost.exe' || path === 'candidate.json' || path === 'resources'
    || path === 'resources/app' || path.startsWith(RUNTIME_PREFIX), 'unexpected package entry');
}

function fileStamp(info) {
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
}

async function openPackageFile(root, entry) {
  const handle = await open(join(root, entry.path), 'r');
  const info = await handle.stat();
  if (!info.isFile() || info.nlink !== 1 || fileStamp(info) !== entry.stamp) {
    await handle.close();
    throw new Error('package changed before file read');
  }
  return handle;
}

async function collectPackageFiles(root) {
  const files = [];
  const names = new Set();
  let entries = 0;
  const visit = async (directory, prefix) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      requireCondition(++entries <= MAX_ENTRIES, 'package entry limit exceeded');
      const path = prefix + entry.name;
      validatePackagePath(path);
      requireCondition(!names.has(path.toLowerCase()), 'case-colliding artifact paths');
      names.add(path.toLowerCase());
      const info = await lstat(join(root, path));
      requireCondition(!info.isSymbolicLink() && (!info.isFile() || info.nlink === 1),
        'linked artifact entry is forbidden');
      if (info.isDirectory()) await visit(join(root, path), path + '/');
      else {
        requireCondition(info.isFile(), 'non-regular artifact entry is forbidden');
        files.push({ path, bytes: info.size, stamp: fileStamp(info) });
      }
    }
  };
  await visit(root, '');
  return files.sort((left, right) => left.path < right.path ? -1 : Number(left.path > right.path));
}

async function readMetadata(root, files, path) {
  const entry = files.find(file => file.path === path);
  requireCondition(entry && entry.bytes <= MAX_METADATA_BYTES, 'missing or oversized artifact metadata');
  const handle = await openPackageFile(root, entry);
  try {
    return JSON.parse((await handle.readFile('utf8')).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('invalid artifact metadata JSON');
  } finally {
    await handle.close();
  }
}

function sourceIdentity(metadata) {
  const values = [metadata.sourceCommit, metadata.sourceSha256, metadata.sourceFiles];
  if (values.every(value => value === undefined)) return null;
  requireCondition(typeof metadata.sourceCommit === 'string' && COMMIT_PATTERN.test(metadata.sourceCommit)
    && typeof metadata.sourceSha256 === 'string' && SHA256_PATTERN.test(metadata.sourceSha256)
    && Number.isSafeInteger(metadata.sourceFiles) && metadata.sourceFiles > 0, 'invalid source identity metadata');
  return {
    commit: metadata.sourceCommit.toLowerCase(),
    sha256: metadata.sourceSha256.toLowerCase(),
    files: metadata.sourceFiles,
  };
}

function candidateIdentity(metadata, executable, runtimeCount) {
  requireCondition(metadata && typeof metadata === 'object' && !Array.isArray(metadata),
    'invalid candidate metadata');
  requireCondition(metadata.releaseAccepted === false, 'candidate must remain unaccepted');
  requireCondition(typeof metadata.sha256 === 'string' && SHA256_PATTERN.test(metadata.sha256)
    && Number.isSafeInteger(metadata.bytes)
    && metadata.bytes > 0 && metadata.bytes <= MAX_EXECUTABLE_BYTES, 'invalid executable identity metadata');
  requireCondition(executable && executable.bytes === metadata.bytes, 'executable size mismatch');
  requireCondition(metadata.runtimeFiles === undefined || metadata.runtimeFiles === runtimeCount,
    'runtime count mismatch');
  requireCondition(metadata.nativeCliRuntime === undefined || typeof metadata.nativeCliRuntime === 'boolean',
    'invalid native runtime metadata');
  requireCondition(metadata.buildProfile === undefined || metadata.buildProfile === 'release', 'invalid build profile');
  return {
    source: sourceIdentity(metadata),
    nativeCliRuntime: metadata.nativeCliRuntime ?? null,
    buildProfile: metadata.buildProfile ?? null,
    executableSha256: metadata.sha256.toLowerCase(),
    executableBytes: metadata.bytes,
    runtimeFiles: runtimeCount,
  };
}

function validateRuntimeManifest(manifest, files) {
  requireCondition(manifest && manifest.schemaVersion === 1 && Array.isArray(manifest.files)
    && manifest.files.length > 0, 'invalid runtime manifest');
  const listed = new Set();
  const available = new Set(files.map(file => file.path));
  for (const path of manifest.files) {
    validateRelativePath(path);
    requireCondition(/^(?:src|scripts)\//.test(path), 'runtime source path outside allowed roots');
    requireCondition(!listed.has(path.toLowerCase()), 'duplicate runtime manifest path');
    listed.add(path.toLowerCase());
    requireCondition(available.has(RUNTIME_PREFIX + path), 'runtime manifest file missing');
  }
  for (const file of files.filter(file => file.path.startsWith(RUNTIME_PREFIX))) {
    const path = file.path.slice(RUNTIME_PREFIX.length);
    requireCondition(listed.has(path.toLowerCase()) || path.startsWith('node_modules/')
      || ['package.json', 'tsconfig.json', 'portable-runtime-manifest.json'].includes(path), 'unlisted runtime file');
  }
  return listed.size;
}

async function hashPackageFile(root, entry) {
  const hash = createHash('sha256');
  const handle = await openPackageFile(root, entry);
  try {
    const stream = handle.createReadStream({ autoClose: false, signal: AbortSignal.timeout(HASH_TIMEOUT_MS) });
    for await (const chunk of stream) hash.update(chunk);
  } finally {
    await handle.close();
  }
  const after = await lstat(join(root, entry.path));
  requireCondition(after.isFile() && !after.isSymbolicLink() && fileStamp(after) === entry.stamp,
    'package changed during inventory');
  return { path: entry.path, bytes: entry.bytes, sha256: hash.digest('hex') };
}

/**
 * 只读核验固定包布局及完整文件内容，返回可供异地拷贝比对的指纹；不执行 EXE、不读取系统配置、不授予发布验收。
 * @param {string} packageRoot 候选包目录，禁止链接目录与越界清单。
 * @returns {Promise<object>} 相对文件清单、内容指纹与明确的未验收状态；布局、元数据或并发改动异常时抛错。
 */
export async function inventoryPortableArtifact(packageRoot) {
  const root = resolve(packageRoot);
  const actualRoot = await realpath(root);
  requireCondition(process.platform === 'win32' ? actualRoot.toLowerCase() === root.toLowerCase() : actualRoot === root,
    'package root must not resolve through a link');
  requireCondition((await lstat(root)).isDirectory(), 'package root must be a directory');
  const before = await collectPackageFiles(root);
  const metadata = await readMetadata(root, before, 'candidate.json');
  const manifest = await readMetadata(root, before, RUNTIME_MANIFEST);
  const runtimeCount = validateRuntimeManifest(manifest, before);
  const candidate = candidateIdentity(metadata, before.find(file => file.path === 'CodeGhost.exe'), runtimeCount);
  const files = [];
  for (const entry of before) files.push(await hashPackageFile(root, entry));
  requireCondition(files.find(file => file.path === 'CodeGhost.exe').sha256 === candidate.executableSha256,
    'executable hash mismatch');
  const after = await collectPackageFiles(root);
  requireCondition(JSON.stringify(before) === JSON.stringify(after), 'package changed during inventory');
  const identity = { schemaVersion: 1, candidate, files };
  return {
    ...identity,
    identitySha256: createHash('sha256').update(JSON.stringify(identity)).digest('hex'),
    status: 'partial',
    releaseAccepted: false,
    scope: 'artifact-content-only',
    sourceRecorded: candidate.source !== null,
    sourceVerified: false,
    limits: ['Not a signature or independent build/security/desktop acceptance.',
      'Source identity is declared metadata, not a verified build origin.',
      'Keep the expected fingerprint independently; replacing both package and fingerprint is not detected.'],
  };
}

/**
 * 将候选包与事先独立保存的 SHA-256 比对，缺失、篡改、混包或无效指纹一律失败。
 * @param {string} packageRoot 候选包目录。
 * @param {string} expectedSha256 独立保管的完整产物指纹，不能从待测包中临时自取。
 * @returns {Promise<object>} 核验后的内容清单；不修改文件或发布状态。
 */
export async function verifyPortableArtifact(packageRoot, expectedSha256) {
  requireCondition(typeof expectedSha256 === 'string' && SHA256_PATTERN.test(expectedSha256),
    'invalid expected fingerprint');
  const result = await inventoryPortableArtifact(packageRoot);
  requireCondition(result.identitySha256 === expectedSha256.toLowerCase(), 'artifact fingerprint mismatch');
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [command, ...args] = process.argv.slice(2);
    requireCondition((command === 'inventory' && args.length === 1) || (command === 'verify' && args.length === 2),
      'usage: portable-artifact-identity.mjs inventory <package> | verify <package> <expected-sha256>');
    const result = command === 'inventory' ? await inventoryPortableArtifact(args[0])
      : await verifyPortableArtifact(args[0], args[1]);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    process.stderr.write('Portable artifact verification failed: ' + error.message + '\n');
    process.exitCode = 1;
  }
}
