import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installerIconPath, installerVersionFromHistory, validateInstallerVersion } from './build-windows-installer.mjs';

test('安装器仅从载荷所属的新候选取ICO，拒绝工作区和其他目录', () => {
  const repository = fileURLToPath(new URL('../../', import.meta.url));
  const candidates = path.join(repository, '.dgb-local/frontend-candidates');
  const root = path.join(candidates, 'build-icon-fixture');
  assert.equal(installerIconPath(path.join(root, 'single-file/CodeGhost.exe')), path.join(root, 'icons/icon.ico'));
  for (const payload of [path.join(repository, 'app/CodeGhost.exe'), path.join(root, 'package/CodeGhost.exe'),
    path.join(candidates, 'other/single-file/CodeGhost.exe'), path.join(repository, 'build-icon-fixture/single-file/CodeGhost.exe'),
    path.join(root, 'single-file/Other.exe')]) assert.throws(() => installerIconPath(payload));
});

test('安装版本和客户端四段版本一致，拒绝非法宏或范围', () => {
  assert.equal(validateInstallerVersion('0.0.1.9'), '0.0.1.9');
  assert.throws(() => validateInstallerVersion('1.0.0.1' + String.fromCharCode(10)));
  for (const version of ['0.0.0.0', '0.1', '1.0.0.65536', '01.0.0.1', '1.0.0.1$PLUGINSDIR', '1.0.0.1\n']) assert.throws(() => validateInstallerVersion(version));
});

test('安装版本从本轮Git生成的产品历史读取，不取启动器内部包版本', async () => {
  const source = 'export const VERSION_HISTORY: VersionHistoryEntry[] = [{"version": "v0.0.1.10"}];\nexport const BUILD_DIRTY = false;';
  assert.equal(installerVersionFromHistory(source), '0.0.1.10');
  assert.throws(() => installerVersionFromHistory(source.replace('false', 'true')));
  assert.throws(() => installerVersionFromHistory(source.replace('v0.0.1.10', 'v0.1.0')));
  assert.throws(() => installerVersionFromHistory(''));
  const packaging = await readFile(new URL('../package-portable.ps1', import.meta.url), 'utf8');
  assert.match(packaging, /--version-from-history \$taskVersionHistory/);
  assert.doesNotMatch(packaging, /VersionInfo\.ProductVersion/);
});

test('安装程序按用户安装，卸载只删除已知程序，不递归删除用户数据', async () => {
  const source = await readFile(new URL('../installer/windows.nsi', import.meta.url), 'utf8');
  assert.match(source, /RequestExecutionLevel user/);
  assert.match(source, /SetShellVarContext current/);
  assert.match(source, /CreateShortcut/);
  assert.match(source, /WriteUninstaller/);
  assert.match(source, /ReadRegStr.*InstallLocation/);
  assert.match(source, /IfErrors uninstall_failed/);
  assert.doesNotMatch(source, /RMDir\s+\/r|Delete\s+.*\*|taskkill|HKLM|APPDATA.*Delete/i);
});

test('安装向导允许选择目录，并默认恢复上次登记的位置', async () => {
  const source = await readFile(new URL('../installer/windows.nsi', import.meta.url), 'utf8');
  const pages = [...source.matchAll(/!insertmacro MUI_PAGE_(WELCOME|DIRECTORY|INSTFILES|FINISH)/g)].map(match => match[1]);
  assert.deepEqual(pages, ['WELCOME', 'DIRECTORY', 'INSTFILES', 'FINISH']);
  assert.ok(source.includes(String.raw`InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "InstallLocation"`));
  assert.doesNotMatch(source, /MUI_DIRECTORYPAGE_VERIFYONLEAVE|MUI_PAGE_CUSTOMFUNCTION_LEAVE/);
});

test('锁定安装工具链并保护候选载荷，不使用另一个版本打包', async () => {
  const source = await readFile(new URL('./build-windows-installer.mjs', import.meta.url), 'utf8');
  const lock = JSON.parse(await readFile(new URL('./windows-installer-toolchain.json', import.meta.url), 'utf8'));
  assert.match(lock.url, /^https:\/\/downloads.sourceforge.net\/project\/nsis\//);
  assert.match(lock.archiveSha256, /^[a-f0-9]{64}$/);
  assert.match(lock.compilerSha256, /^[a-f0-9]{64}$/);
  assert.match(source, /inspectPortableLauncherPe\(bytes\)/);
  assert.match(source, /payloadSha256/);
  assert.match(source, /compilerSha256/);
  assert.match(source, /verifyWindowsIcon\(bytes, icon, 1\)/);
  assert.doesNotMatch(source, /path\.join\(appRoot, 'src-tauri\/icons\/icon\.ico'\)/);
  assert.match(source, /仅接受本轮隔离候选/);
});
