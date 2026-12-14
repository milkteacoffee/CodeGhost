import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { scanDirectory, scanFileList } from './portable-security.mjs';
import { portableProfile, profileForSchema } from './portable-windows-profile.mjs';
import { mapBuildFiles } from './portable-build-work.mjs';

const ids = ['webview2', 'node'];
const lockPath = fileURLToPath(new URL('./portable-runtimes.lock.json', import.meta.url));
const maximumFiles = 20000;
const maximumFileBytes = 512000000;
const maximumExpandedBytes = 2000000000;
const hosts = { node: 'nodejs.org', webview2: 'msedge.sf.dl.delivery.mp.microsoft.com' };
export const requiredRuntimeFiles = ['webview2/msedgewebview2.exe', 'webview2/msedge.dll', 'webview2/icudtl.dat',
  'webview2/CodeGhost-redistribution-terms.html',
  'node/node.exe', 'node/LICENSE', 'node/node_modules/npm/bin/npm-cli.js', 'node/node_modules/npm/bin/npx-cli.js'];
const crcTable = Array.from({ length: 256 }, (_, start) => {
  let value = start;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1;
  return value >>> 0;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) crc = crcTable[(crc ^ value) & 255] ^ crc >>> 8;
  return (crc ^ 0xffffffff) >>> 0;
}

export function safePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 240 && value.split('/').every(part => {
    return part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !/[:*?"<>|]/.test(part) && !part.includes(String.fromCharCode(92)) && ![...part].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
      && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(part.split('.')[0]);
  });
}

export function sourceUrl(id, value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.hostname !== hosts[id] || url.port || url.username || url.password || url.search || url.hash
    || value.includes(String.fromCharCode(92))) throw new Error('runtime source must be a pinned official HTTPS URL');
  return url;
}

export async function readLock() {
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  if (lock.schemaVersion !== 1 || lock.platform !== 'windows-x64' || lock.exeBudgetBytes !== 58000000
    || lock.archiveBudgetBytes !== 700000000 || lock.expandedBudgetBytes !== maximumExpandedBytes
    || lock.components?.length !== ids.length || new Set(lock.components.map(item => item.id)).size !== ids.length) throw new Error('invalid runtime lock');
  for (const item of lock.components) {
    if (!ids.includes(item.id) || !/^\d+(?:\.\d+){2,3}$/.test(item.version) || !/^[a-f0-9]{64}$/.test(item.sha256)
      || !Number.isSafeInteger(item.bytes) || item.bytes <= 0 || item.bytes > lock.archiveBudgetBytes || !safePath(item.prefix)
      || !['cab', 'zip'].includes(item.format) || !item.license || !item.publisher) throw new Error('invalid pinned runtime component');
    sourceUrl(item.id, item.url);
    if (item.id === 'webview2' && (item.licenseSourceUrl !== 'https://developer.microsoft.com/microsoft-edge/api/eula/webview2?locale=en-us&fixed=true'
      || !/^[a-f0-9]{64}$/.test(item.licenseSha256))) throw new Error('WebView2 redistribution terms must be pinned');
  }
  return lock;
}

async function ordinary(path, directory) {
  const metadata = await lstat(path);
  const actual = await realpath(path), expected = resolve(path);
  if (metadata.isSymbolicLink() || (directory ? !metadata.isDirectory() : !metadata.isFile())
    || (process.platform === 'win32' ? actual.toLowerCase() !== expected.toLowerCase() : actual !== expected)) {
    throw new Error('runtime path must be an ordinary local path without links');
  }
  for (let parent = dirname(path); parent !== dirname(parent); parent = dirname(parent)) {
    if ((await lstat(parent)).isSymbolicLink()) throw new Error('runtime ancestor must not be a link');
  }
  return metadata;
}

export async function fileHash(path) {
  await ordinary(path, false);
  const handle = await open(path, 'r');
  const hash = createHash('sha256');
  try { for await (const bytes of handle.createReadStream({ autoClose: false })) hash.update(bytes); }
  finally { await handle.close(); }
  return hash.digest('hex');
}

async function checkArchive(path, item) {
  const metadata = await ordinary(path, false);
  if (metadata.size !== item.bytes || await fileHash(path) !== item.sha256) throw new Error('runtime archive checksum mismatch: ' + item.id);
}

export async function downloadRuntimes(cache, { fetchImpl = fetch, signal, report = () => {}, profile: profileName = 'offline' } = {}) {
  const profile = portableProfile(profileName);
  const lock = await readLock();
  const root = resolve(cache);
  await mkdir(root, { recursive: true });
  await ordinary(root, true);
  for (const item of lock.components.filter(item => profile.components.includes(item.id))) {
    signal?.throwIfAborted();
    const destination = join(root, item.sha256 + '.' + item.format);
    try { await lstat(destination); await checkArchive(destination, item); report({ id: item.id, cached: true }); continue; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const url = sourceUrl(item.id, item.url);
    const requestSignal = signal || AbortSignal.timeout(600000);
    let response;
    try {
      response = await fetchImpl(url, { redirect: 'manual', signal: requestSignal });
    } catch (error) {
      requestSignal.throwIfAborted();
      throw new Error(`runtime download failed: ${item.id} (${url.hostname}); pinned HTTPS request failed; automatic mirror fallback is disabled`, { cause: error });
    }
    if (response.redirected || response.status >= 300 && response.status < 400) {
      try { await response.body?.cancel?.(); } catch {}
      throw new Error(`runtime download refused redirect: ${item.id} (${url.hostname}, HTTP ${response.status}); independently approve and pin a direct official source before retrying; no redirect or mirror was followed`);
    }
    if (!response.ok || !response.body) throw new Error(`runtime download failed: ${item.id} (${url.hostname}, HTTP ${response.status}); no trusted archive was created`);
    const temporary = join(root, '.' + item.id + '-' + crypto.randomUUID() + '.partial');
    const handle = await open(temporary, 'wx');
    let bytes = 0;
    const hash = createHash('sha256');
    try {
      for await (const chunk of response.body) {
        signal?.throwIfAborted(); bytes += chunk.length;
        if (bytes > item.bytes) throw new Error('runtime download exceeds pinned size');
        hash.update(chunk); await handle.write(chunk);
      }
      if (bytes !== item.bytes || hash.digest('hex') !== item.sha256) throw new Error('runtime download integrity mismatch');
      await handle.close();
      await copyFile(temporary, destination, constants.COPYFILE_EXCL);
      report({ id: item.id, cached: false, bytes });
    } finally { await handle.close(); await rm(temporary, { force: true }); }
  }
  return lock;
}

function entryTable(entries) {
  if (!entries.length || entries.length > maximumFiles) throw new Error('archive entry limit');
  const names = new Map();
  let total = 0;
  for (const entry of entries) {
    if (!safePath(entry.path) || names.has(entry.path.toLowerCase()) || !Number.isSafeInteger(entry.bytes)
      || entry.bytes < 0 || entry.bytes > maximumFileBytes) throw new Error('unsafe or duplicate archive path');
    names.set(entry.path.toLowerCase(), entry); total += entry.bytes;
    if (total > maximumExpandedBytes) throw new Error('archive expanded size limit');
  }
  for (const entry of entries) {
    const parts = entry.path.split('/');
    for (let length = 1; length < parts.length; length++) {
      if (names.get(parts.slice(0, length).join('/').toLowerCase())?.directory === false) throw new Error('archive file-directory collision');
    }
  }
  return entries;
}

export function zipEntries(bytes) {
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < Math.max(0, bytes.length - 65557) || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) throw new Error('invalid ZIP footer');
  const count = bytes.readUInt16LE(end + 10), centralSize = bytes.readUInt32LE(end + 12), central = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== count || count > maximumFiles || central + centralSize !== end) throw new Error('split or ZIP64 archive refused');
  let cursor = central;
  const entries = [];
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error('invalid ZIP directory');
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10);
    const nameLength = bytes.readUInt16LE(cursor + 28), extraLength = bytes.readUInt16LE(cursor + 30), commentLength = bytes.readUInt16LE(cursor + 32);
    const endEntry = cursor + 46 + nameLength + extraLength + commentLength;
    if (endEntry > end || flags & ~0x808 || ![0, 8].includes(method) || bytes.readUInt16LE(cursor + 34) !== 0) throw new Error('unsupported ZIP entry');
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    const directory = name.endsWith('/');
    const attributes = bytes.readUInt32LE(cursor + 38), unixKind = attributes >>> 16 & 0xf000;
    if (![0, 0x8000, 0x4000].includes(unixKind) || Boolean(attributes & 0x400)) throw new Error('ZIP links or reparse files refused');
    const offset = bytes.readUInt32LE(cursor + 42), size = bytes.readUInt32LE(cursor + 24), compressed = bytes.readUInt32LE(cursor + 20);
    if (offset + 30 > central || bytes.readUInt32LE(offset) !== 0x04034b50) throw new Error('invalid ZIP local entry');
    const localNameSize = bytes.readUInt16LE(offset + 26), localExtra = bytes.readUInt16LE(offset + 28), data = offset + 30 + localNameSize + localExtra;
    if (!nameBytes.equals(bytes.subarray(offset + 30, offset + 30 + localNameSize)) || bytes.readUInt16LE(offset + 8) !== method
      || bytes.readUInt16LE(offset + 6) !== flags || data + compressed > central) throw new Error('ZIP local header mismatch');
    if (directory && (size || compressed)) throw new Error('ZIP directory data refused');
    entries.push({ path: directory ? name.slice(0, -1) : name, directory, bytes: size, compressed, data, method, crc: bytes.readUInt32LE(cursor + 16) });
    cursor = endEntry;
  }
  if (cursor !== end) throw new Error('ZIP central size mismatch');
  return entryTable(entries);
}

export function cabEntries(bytes) {
  if (bytes.length < 36 || bytes.toString('ascii', 0, 4) !== 'MSCF' || bytes.readUInt16LE(34) !== 0) throw new Error('invalid CAB header');
  const declared = bytes.readUInt32LE(8), count = bytes.readUInt16LE(28), folders = bytes.readUInt16LE(26), flags = bytes.readUInt16LE(30);
  if (declared > bytes.length || declared < 36 || flags & 3 || !folders) throw new Error('split CAB refused');
  let cursor = bytes.readUInt32LE(16);
  const entries = [];
  for (let index = 0; index < count; index++) {
    if (cursor + 16 > declared || bytes.readUInt16LE(cursor + 8) >= folders) throw new Error('invalid CAB file record');
    const end = bytes.indexOf(0, cursor + 16);
    if (end < 0 || end >= declared) throw new Error('invalid CAB filename');
    const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(cursor + 16, end)).replaceAll(String.fromCharCode(92), '/');
    entries.push({ path: name, directory: false, bytes: bytes.readUInt32LE(cursor) });
    cursor = end + 1;
  }
  return entryTable(entries);
}

async function inventoryPaths(root, prefix, files) {
  await ordinary(join(root, prefix), true);
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? prefix + '/' + entry.name : entry.name;
    if (!safePath(path)) throw new Error('unsafe runtime inventory path');
    if (entry.isDirectory()) {
      await ordinary(join(root, path), true);
      await inventoryPaths(root, path, files);
    } else {
      files.push(path);
    }
    if (files.length > maximumFiles) throw new Error('runtime file limit');
  }
}

export async function inventory(root, prefix = '') {
  const paths = [];
  await inventoryPaths(root, prefix, paths);
  paths.sort();
  return mapBuildFiles(paths, async path => {
    const absolute = join(root, path), metadata = await ordinary(absolute, false);
    return { path, bytes: metadata.size, sha256: await fileHash(absolute) };
  });
}

export async function extractArchive(archive, item, destination) {
  const bytes = await readFile(archive);
  const entries = item.format === 'zip' ? zipEntries(bytes) : cabEntries(bytes);
  if (!entries.every(entry => entry.path === item.prefix || entry.path.startsWith(item.prefix + '/'))) throw new Error('archive prefix mismatch');
  if (item.format === 'zip') {
    for (const entry of entries) {
      const target = join(destination, entry.path);
      await mkdir(entry.directory ? target : dirname(target), { recursive: true });
      if (!entry.directory) {
        const output = zipPayload(bytes, entry);
        await writeFile(target, output, { flag: 'wx' });
      }
    }
  } else {
    if (process.platform !== 'win32') throw new Error('CAB extraction requires Windows');
    const expand = join(process.env.SystemRoot || 'C:/Windows', 'System32/expand.exe');
    await ordinary(expand, false);
    const result = spawnSync(expand, [archive, '-F:*', destination], { windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 180000 });
    if (result.error || result.status !== 0) throw new Error('CAB extraction failed');
  }
  const actual = await inventory(destination);
  const expected = entries.filter(entry => !entry.directory).map(({ path, bytes }) => ({ path, bytes })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (JSON.stringify(actual.map(({ path, bytes }) => ({ path, bytes }))) !== JSON.stringify(expected)) throw new Error('archive extraction inventory mismatch');
}

export function zipPayload(bytes, entry) {
  const data = bytes.subarray(entry.data, entry.data + entry.compressed);
  const output = entry.method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, entry.bytes) });
  if (output.length !== entry.bytes || crc32(output) !== entry.crc) throw new Error('ZIP expanded size or CRC mismatch');
  return output;
}

export async function verifyPublisher(root, item) {
  if (process.platform !== 'win32') throw new Error('publisher verification requires Windows');
  const filename = { webview2: 'msedgewebview2.exe', node: 'node.exe' }[item.id];
  if (!filename) throw new Error('unsupported runtime component');
  const executable = join(root, filename);
  const escaped = executable.replaceAll("'", "''");
  const script = "$signature=Get-AuthenticodeSignature -LiteralPath '" + escaped + "'; @{status=[string]$signature.Status;subject=$signature.SignerCertificate.Subject;thumbprint=$signature.SignerCertificate.Thumbprint}|ConvertTo-Json -Compress";
  const powershell = join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 60000 });
  if (result.error || result.status !== 0) throw new Error('runtime publisher check failed');
  const signature = JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
  if (signature.status !== 'Valid' || !signature.subject?.includes(item.publisher)) throw new Error('runtime publisher is not trusted: ' + item.id + ' (' + signature.status + ')');
  return { id: item.id, status: signature.status, subject: signature.subject, thumbprint: signature.thumbprint };
}

export async function stageRuntimes(cache, destination, profileName = 'offline') {
  const profile = portableProfile(profileName);
  const lock = await readLock();
  const components = lock.components.filter(item => profile.components.includes(item.id));
  const output = resolve(destination), parent = dirname(output);
  await ordinary(parent, true);
  try { await lstat(output); throw new Error('runtime output already exists'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const staging = await mkdtemp(join(parent, '.runtime-stage-'));
  const receipts = [];
  try {
    for (const item of components) {
      const archive = join(resolve(cache), item.sha256 + '.' + item.format);
      await checkArchive(archive, item);
      const extracted = join(staging, 'extract-' + item.id);
      await mkdir(extracted);
      await extractArchive(archive, item, extracted);
      const source = join(extracted, item.prefix);
      receipts.push(await verifyPublisher(source, item));
      await mkdir(join(staging, 'runtimes'), { recursive: true });
      await rename(source, join(staging, 'runtimes', item.id));
      await rm(extracted, { recursive: true });
    }
    const webview = components.find(item => item.id === 'webview2');
    if (webview) {
      const license = (await readFile(new URL('./licenses/webview2-fixed-version.html', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trimEnd();
      if (createHash('sha256').update(license).digest('hex') !== webview.licenseSha256) throw new Error('WebView2 redistribution terms changed');
      await writeFile(join(staging, 'runtimes/webview2/CodeGhost-redistribution-terms.html'), license, { flag: 'wx' });
    }
    const files = (await inventory(join(staging, 'runtimes'))).map(file => ({ ...file, path: 'runtimes/' + file.path }));
    const manifest = { schemaVersion: profile.schemaVersion, platform: lock.platform,
      components: components.map(item => ({ id: item.id, version: item.version, sourceUrl: item.url, archiveSha256: item.sha256, license: item.license })), files };
    await writeFile(join(staging, 'portable-runtime.json'), JSON.stringify(manifest) + '\n', { flag: 'wx' });
    await writeFile(join(staging, 'runtime-supply-chain.json'), JSON.stringify({ schemaVersion: 1, releaseAccepted: false, signatures: receipts,
      transformations: webview ? [{ id: 'webview2-license-copy', sourceUrl: webview.licenseSourceUrl, sha256: webview.licenseSha256 }] : [] }, null, 2) + '\n', { flag: 'wx' });
    await writeFile(join(staging, 'THIRD-PARTY-NOTICES.txt'), components.map(item => item.id + ' ' + item.version + '\n' + item.license + '\nSource: ' + item.url + '\nSHA256: ' + item.sha256).join('\n\n') + '\n', { flag: 'wx' });
    const findings = [];
    for (const id of profile.components) {
      const componentFindings = await scanDirectory(join(staging, 'runtimes', id));
      findings.push(...componentFindings.map(finding => ({ ...finding, path: 'runtimes/' + id + '/' + finding.path })));
    }
    await writeFile(join(staging, 'vendor-security-review.json'), JSON.stringify({ schemaVersion: 1,
      status: findings.length ? 'needs-independent-review' : 'scanner-clear-not-accepted', releaseAccepted: false,
      pinnedArchiveSha256: components.map(item => ({ id: item.id, sha256: item.sha256 })), findings }, null, 2) + '\n', { flag: 'wx' });
    await rename(staging, output);
    return { directory: output, manifest: join(output, 'portable-runtime.json'), sha256: await fileHash(join(output, 'portable-runtime.json')), schemaVersion: profile.schemaVersion, profile: profile.name, files: files.length, vendorFindings: findings.length, releaseAccepted: false };
  } finally {
    if (dirname(staging) !== parent || !staging.startsWith(join(parent, '.runtime-stage-'))) throw new Error('unsafe staging cleanup');
    await rm(staging, { recursive: true, force: true });
  }
}

export async function verifyRuntimeDirectory(root) {
  const directory = resolve(root);
  const path = join(directory, 'portable-runtime.json');
  const metadata = await ordinary(path, false);
  if (metadata.size > 8000000) throw new Error('runtime manifest too large');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  const profile = profileForSchema(manifest.schemaVersion);
  const lock = await readLock();
  const components = lock.components.filter(item => profile.components.includes(item.id));
  if (manifest.platform !== lock.platform || manifest.components?.length !== components.length
    || Object.keys(manifest).sort().join(',') !== 'components,files,platform,schemaVersion') throw new Error('invalid runtime manifest');
  const expectedComponents = components.map(item => ({ id: item.id, version: item.version, sourceUrl: item.url, archiveSha256: item.sha256, license: item.license }));
  if (JSON.stringify(manifest.components) !== JSON.stringify(expectedComponents)) throw new Error('runtime manifest is not pinned');
  const files = (await inventory(join(directory, 'runtimes'))).map(file => ({ ...file, path: 'runtimes/' + file.path }));
  if (requiredRuntimeFiles.filter(path => profile.components.includes(path.split('/')[0])).some(path => !files.some(file => file.path === 'runtimes/' + path))
    || files.some(file => !profile.components.some(id => file.path.startsWith('runtimes/' + id + '/')) || file.bytes > maximumFileBytes)
    || files.reduce((total, file) => total + file.bytes, 0) > maximumExpandedBytes) throw new Error('runtime required files or expanded size invalid');
  if (JSON.stringify(files) !== JSON.stringify(manifest.files)) throw new Error('runtime content fingerprint mismatch');
  return { sha256: await fileHash(path), files: files.length, schemaVersion: profile.schemaVersion, profile: profile.name, releaseAccepted: false };
}

export async function scanCompleteCandidate(root) {
  await verifyRuntimeDirectory(root);
  const all = await inventory(root);
  const applicationFiles = all.filter(file => !file.path.startsWith('runtimes/')).map(file => file.path);
  const findings = await scanFileList(root, applicationFiles);
  if (findings.length) throw new Error('application credential scan blocked');
  const vendorReview = JSON.parse(await readFile(join(root, 'vendor-security-review.json'), 'utf8'));
  if (!Array.isArray(vendorReview.findings) || vendorReview.releaseAccepted !== false) throw new Error('vendor security review record missing');
  return { applicationFindings: 0, vendorFindings: vendorReview.findings.length, status: 'independent-review-required', releaseAccepted: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, first, second, ...extra] = process.argv.slice(2);
  try {
    if (!first || extra.length) throw new Error('usage: download|download-windows <cache> | stage|stage-windows <cache> <new-directory> | verify <directory>');
    let result;
    if (command === 'download' && !second) result = await downloadRuntimes(first);
    else if (command === 'download-windows' && !second) result = await downloadRuntimes(first, { profile: 'windows-system' });
    else if (command === 'stage' && second) result = await stageRuntimes(first, second);
    else if (command === 'stage-windows' && second) result = await stageRuntimes(first, second, 'windows-system');
    else if (command === 'verify' && !second) result = await verifyRuntimeDirectory(first);
    else throw new Error('invalid runtime command');
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
