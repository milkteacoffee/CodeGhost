import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inventory, zipEntries, zipPayload } from './portable-runtimes.mjs';
import { inspectPortableLauncherPe, MAX_SINGLE_EXE_BYTES } from './portable-single-file.mjs';
import { verifyWindowsIcon } from './windows-icon.mjs';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const repositoryRoot = path.resolve(appRoot, '..');
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

export function validateInstallerVersion(version) {
  assert.equal(version.trim(), version);
  assert.match(version, /^(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){3}$/);
  assert.ok(version.split('.').every(part => Number(part) <= 65535));
  assert.notEqual(version, '0.0.0.0');
  return version;
}

export function installerVersionFromHistory(source) {
  const match = source.match(/export const VERSION_HISTORY:\s*VersionHistoryEntry\[\]\s*=\s*\[\s*\{\s*"version":\s*"v([^"]+)"/);
  assert.ok(match, '缺少本轮生成的产品版本');
  assert.match(source, /export const BUILD_DIRTY = false/);
  return validateInstallerVersion(match[1]);
}

/** 从本轮载荷所在的隔离候选定位新ICO，拒绝回退到工作区旧图标。 */
export function installerIconPath(payloadPath) {
  const payload = path.resolve(payloadPath);
  const directory = path.dirname(payload);
  const candidate = path.dirname(directory);
  assert.equal(path.basename(payload), 'CodeGhost.exe');
  assert.equal(path.basename(directory), 'single-file', '安装载荷必须来自本轮单文件目录');
  assert.ok(path.basename(candidate).startsWith('build-'), '安装图标必须绑定隔离候选');
  assert.equal(path.dirname(candidate).toLowerCase(), path.resolve(repositoryRoot, '.dgb-local/frontend-candidates').toLowerCase());
  return path.join(candidate, 'icons/icon.ico');
}

export async function buildWindowsInstaller({ payloadPath, payloadSha256, version, compilerPath, outputPath, toolchainArchivePath }) {
  assert.equal(process.platform, 'win32', 'Windows 安装包必须在 Windows 构建');
  validateInstallerVersion(version);
  assert.match(payloadSha256, /^[a-f0-9]{64}$/);
  const payload = await realpath(payloadPath);
  const candidates = path.resolve(repositoryRoot, '.dgb-local/frontend-candidates') + path.sep;
  assert.ok(payload.toLowerCase().startsWith(candidates.toLowerCase()), '仅接受本轮隔离候选，不读取旧正式包');
  assert.equal(path.basename(payload), 'CodeGhost.exe');
  const metadata = await lstat(payloadPath);
  assert.ok(metadata.isFile() && !metadata.isSymbolicLink() && metadata.size <= MAX_SINGLE_EXE_BYTES);
  const bytes = await readFile(payload);
  assert.equal(checksum(bytes), payloadSha256, '安装载荷必须与已核验候选一致');
  inspectPortableLauncherPe(bytes);
  const iconPath = installerIconPath(payload);
  const iconMetadata = await lstat(iconPath);
  assert.ok(iconMetadata.isFile() && !iconMetadata.isSymbolicLink());
  assert.equal((await realpath(iconPath)).toLowerCase(), iconPath.toLowerCase(), '安装图标不能通过链接指向旧资源');
  const icon = await readFile(iconPath);
  verifyWindowsIcon(bytes, icon, 1);
  const toolchain = JSON.parse(await readFile(new URL('./windows-installer-toolchain.json', import.meta.url), 'utf8'));
  const toolArchive = await readFile(toolchainArchivePath);
  assert.equal(checksum(toolArchive), toolchain.archiveSha256, 'NSIS 工具归档与锁定散列不符');
  const prefix = 'nsis-' + toolchain.version + '/';
  const expectedTools = zipEntries(toolArchive).filter(entry => !entry.directory).map(entry => {
    assert.ok(entry.path.startsWith(prefix));
    return { path: entry.path.slice(prefix.length), bytes: entry.bytes, sha256: checksum(zipPayload(toolArchive, entry)) };
  }).sort((first, second) => first.path < second.path ? -1 : first.path > second.path ? 1 : 0);
  assert.deepEqual(await inventory(path.dirname(compilerPath)), expectedTools, 'NSIS 工具、插件或语言文件被修改');
  assert.equal(checksum(await readFile(compilerPath)), toolchain.compilerSha256, 'NSIS 编译器与锁定散列不符');
  const output = path.resolve(outputPath);
  assert.equal(path.basename(output), 'CodeGhost-Setup.exe');
  assert.equal(path.dirname(output).toLowerCase(), path.dirname(payload).toLowerCase(), '安装输出必须与已核验载荷同目录');
  assert.ok(output.toLowerCase().startsWith(candidates.toLowerCase()), '安装程序只输出到隔离候选');
  for (const value of [payload, output, appRoot, iconPath]) assert.ok(![...value].some(character => character.charCodeAt(0) < 32 || character === '$' || character.charCodeAt(0) === 34), '安装构建路径含不支持的控制或宏字符');
  assert.equal(await lstat(output).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; }), false, '不覆盖已有安装候选');
  await mkdir(path.dirname(output), { recursive: true });
  const result = spawnSync(compilerPath, ['/NOCONFIG', '/V2', '/INPUTCHARSET', 'UTF8', '/DPAYLOAD=' + payload, '/DOUTPUT=' + output,
    '/DVERSION=' + version, '/DICON=' + iconPath, path.join(appRoot, 'installer/windows.nsi')],
    { cwd: appRoot, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const installer = await readFile(output);
  assert.ok(installer.length > 0 && installer.length <= MAX_SINGLE_EXE_BYTES);
  assert.equal(installer.toString('ascii', 0, 2), 'MZ');
  const report = { schemaVersion: 1, artifactKind: 'windows-user-installer', version, bytes: installer.length,
    sha256: checksum(installer), payloadSha256, iconSha256: checksum(icon), compilerVersion: toolchain.version, compilerSha256: toolchain.compilerSha256,
    installScope: 'current-user', userDataRemovedOnUninstall: false, signed: false, desktopAccepted: false };
  await writeFile(output + '.json', JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] === '--version-from-history') {
    assert.equal(process.argv.length, 4);
    console.log(installerVersionFromHistory(await readFile(process.argv[3], 'utf8')));
  } else {
    const [payloadPath, payloadSha256, version, compilerPath, outputPath, toolchainArchivePath] = process.argv.slice(2);
    console.log(JSON.stringify(await buildWindowsInstaller({ payloadPath, payloadSha256, version, compilerPath, outputPath, toolchainArchivePath })));
  }
}
