import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const source = path.join(repository, 'app/src-tauri/src');
const evidence = path.resolve(process.env.CODEGHOST_FILE_NATIVE_EVIDENCE || path.join(repository, '.dgb-local/workbench-polish-20261205/native'));
await mkdir(path.join(evidence, 'src'), { recursive: true });
const original = await readFile(path.join(source, 'local_file_browser.rs'), 'utf8');
const command = /#\[tauri::command\][\s\S]*?\n(?=#\[cfg\(test\)\])/;
if (!command.test(original)) throw new Error('原生包装边界变化，拒绝生成不完整测试源');
const include = file => path.join(source, file).replaceAll('\\', '/');
const browser = original.replace(command, '').replace('"local_file_operations.rs"', JSON.stringify(include('local_file_operations.rs')));
await writeFile(path.join(evidence, 'src/browser.rs'), browser);
const pageSource = await readFile(path.join(source, 'text_file_page.rs'), 'utf8');
const pageWrappers = /\npub fn workspace_page\([\s\S]*?\n(?=#\[cfg\(test\)\])/;
if (!pageWrappers.test(pageSource)) throw new Error('分页IPC包装边界变化，拒绝省略真实分页实现');
const pageRuntime = pageSource.replace(pageWrappers, '\n');
const pageTests = pageRuntime.indexOf('\n#[cfg(test)]');
if (pageTests < 0) throw new Error('分页生产/测试边界变化');
// 此夹具只运行浏览和本地工具测试；完整Workspace分页权限专项需使用原应用测试入口。
const page = pageRuntime.slice(0, pageTests).replace(/#\[path = "(text_file_[a-z_]+\.rs)"\]/g,
  (_match, file) => '#[path = ' + JSON.stringify(include(file)) + ']');
await writeFile(path.join(evidence, 'src/text_file_page.rs'), page);
await writeFile(path.join(evidence, 'src/lib.rs'), `#![allow(dead_code)]
mod local_tools {
  #[path = ${JSON.stringify(include('local_tools/contract.rs'))}] pub mod contract;
  #[path = ${JSON.stringify(include('local_tools/files.rs'))}] pub mod files;
}
mod text_file_page;
#[path = ${JSON.stringify(include('text_edit.rs'))}] mod text_edit;
#[path = ${JSON.stringify(include('encoded_text.rs'))}] mod encoded_text;
#[path = ${JSON.stringify(include('source_files.rs'))}] mod source_files;
mod browser;
`);
await writeFile(path.join(evidence, 'Cargo.toml'), `[package]
name = "codeghost-local-browser-regression"
version = "0.0.0"
edition = "2021"
[dependencies]
base64 = "0.22"
encoding_rs = "0.8"
ignore = "0.4"
url = "2.5"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.10"
same-file = "1.0"
getrandom = "0.3"
tempfile = "3"
[target.'cfg(windows)'.dependencies]
windows-sys = { version = "0.61.2", features = ["Win32_Foundation", "Win32_Storage_FileSystem", "Win32_Security"] }
`);
const start = Date.now();
const instrument = process.env.CODEGHOST_FILE_NATIVE_COVERAGE === '1';
const profileDirectory = path.join(evidence, 'profiles-' + Date.now());
if (instrument) await mkdir(profileDirectory);
const result = spawnSync('cargo', ['test', '--manifest-path', path.join(evidence, 'Cargo.toml'), '--offline', '--', '--nocapture'], {
  cwd: repository, encoding: 'utf8', timeout: 300000, windowsHide: true, maxBuffer: 5_000_000,
  env: { ...process.env, RUST_TEST_THREADS: '1',
    ...(instrument ? { RUSTFLAGS: '-C instrument-coverage', LLVM_PROFILE_FILE: path.join(profileDirectory, 'browser-%p-%m.profraw') } : {}) },
});
await writeFile(path.join(evidence, 'cargo.log'), (result.stdout || '') + (result.stderr || ''));
await writeFile(path.join(evidence, 'report.json'), JSON.stringify({ status: result.status === 0 ? 'passed' : 'failed',
  sourceSha256: createHash('sha256').update(original).digest('hex'), elapsedMs: Date.now() - start,
  scope: '真实Rust浏览/文件操作、本地工具句柄及分页生产实现；独立合成目录，仅运行浏览与本地工具专项，Workspace分页权限专项not_run', error: result.error?.message }, null, 2));
console.log((result.stdout || '') + (result.stderr || ''));
if (result.status !== 0) process.exitCode = 1;
if (instrument && result.status === 0) {
  const bin = process.env.CODEGHOST_LLVM_BIN || 'bin';
  const profiles = (await readdir(profileDirectory)).filter(file => file.endsWith('.profraw')).map(file => path.join(profileDirectory, file));
  const merged = path.join(evidence, 'coverage.profdata');
  const merge = spawnSync(path.join(bin, 'llvm-profdata.exe'), ['merge', '-sparse', ...profiles, '-o', merged], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (merge.status !== 0) throw Error(merge.stderr);
  const executable = /Running unittests[^\r\n]*\(([^\r\n]+\.exe)\)/.exec(result.stderr)?.[1];
  if (!executable) throw Error('未取得真实专项可执行文件');
  const exported = spawnSync(path.join(bin, 'llvm-cov.exe'), ['export', path.resolve(repository, executable), '--instr-profile', merged], {
    encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 30_000_000,
  });
  if (exported.status !== 0) throw Error(exported.stderr);
  const coverage = JSON.parse(exported.stdout);
  const files = coverage.data[0].files.filter(file => /local_file_operations\.rs$/.test(file.filename)
    || file.filename.replaceAll('\\', '/').endsWith('/native/src/browser.rs'));
  await writeFile(path.join(evidence, 'coverage.json'), JSON.stringify({ files: files.map(file => ({ filename: file.filename, summary: file.summary })) }, null, 2));
  await writeFile(path.join(evidence, 'coverage-full.json'), exported.stdout);
  console.log(JSON.stringify(files.map(file => ({ filename: file.filename, summary: file.summary }))));
}
