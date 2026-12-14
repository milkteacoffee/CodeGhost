import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 独立编译真实生产模块，避免为工作区观察单测启动用户桌面或读取个人配置。
const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const output = path.resolve(process.env.CODEGHOST_OBSERVATION_OUTPUT || path.join(root, '.dgb-local/settings-verification-20261127/native'));
assert.ok(output.startsWith(root + path.sep), '测试产物须在当前仓库内');
await mkdir(path.join(output, 'src'), { recursive: true });
await writeFile(path.join(output, 'Cargo.toml'), '[package]\nname="verification-observation-tests"\nversion="0.1.0"\nedition="2021"\n[dependencies]\nignore="0.4"\nserde={version="1",features=["derive"]}\nserde_json="1"\nsha2="0.10"\nnotify="=8.2.0"\ngetrandom="0.3"\ntempfile="3"\n');
if (process.platform === 'win32') {
  await writeFile(path.join(output, 'Cargo.toml'), '\n[target.\'cfg(windows)\'.dependencies]\nwindows-sys={version="0.61.2",features=["Win32_Foundation","Win32_Storage_FileSystem","Win32_Security","Win32_System_IO","Win32_System_Threading"]}\n', { flag: 'a' });
}
const modules = ['child_environment', 'verification_environment', 'verification_watch', 'workspace_changes'];
// 副本仅追加独立测试，生产前缀逐字节保持；不改实际工作区源码。
const copied = new Set(['verification_watch', 'verification_watch_windows']);
for (const name of copied) {
  const source = await readFile(path.join(root, 'app/src-tauri/src', name + '.rs'), 'utf8');
  const testFile = name === 'verification_watch' ? 'verification-watch-boundaries.test.rs' : 'verification-watch-windows-boundaries.test.rs';
  const tests = await readFile(path.join(root, 'app/scripts', testFile), 'utf8');
  const snapshot = source + '\n' + tests;
  assert.equal(snapshot.slice(0,source.length),source);
  await writeFile(path.join(output, 'src', name + '.rs'),snapshot);
}
await writeFile(path.join(output, 'src/lib.rs'), modules.map(name =>
  '#[path=' + JSON.stringify((copied.has(name) ? path.join(output,'src',name+'.rs') : path.join(root,'app/src-tauri/src',name+'.rs')).replaceAll('\\','/')) + '] mod ' + name + ';').join('\n'));
const child = spawn('cargo', ['test', '--offline', '--manifest-path', path.join(output, 'Cargo.toml'), '--', '--test-threads=4'],
  { cwd: root, stdio: 'inherit', windowsHide: true });
const deadline = setTimeout(() => {
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill();
}, 240_000);
const status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
clearTimeout(deadline);
assert.equal(status, 0, '真实 Rust 工作区观察测试失败');
