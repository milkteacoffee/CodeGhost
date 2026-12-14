import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const directory = await mkdtemp(join(tmpdir(), 'codeghost-workspace-source-'));
const source = fileURLToPath(new URL('../src-tauri/src/workspace_changes.rs', import.meta.url)).replaceAll('\\', '/');
try {
  await mkdir(join(directory, 'src'));
  await writeFile(join(directory, 'Cargo.toml'), `[package]
name = "codeghost-workspace-source-check"
version = "0.0.0"
edition = "2021"

[dependencies]
ignore = "0.4"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.10"
tempfile = "3"
`);
  await writeFile(join(directory, 'src/lib.rs'), `#[allow(dead_code)]\n#[path = ${JSON.stringify(source)}]\nmod workspace_changes;\n`);
  const code = await new Promise((resolve, reject) => {
    const child = spawn('cargo', ['test', '--offline', '--manifest-path', join(directory, 'Cargo.toml'), '--target-dir', join(directory, 'target')], {
      cwd: directory, stdio: 'inherit', shell: false,
    });
    child.on('error', reject);
    child.on('close', resolve);
  });
  assert.equal(code, 0, '当前工作区变更检测源码测试失败');
  console.log('PASS 工作区变更源码隔离测试：不启动桌面应用，不读取或覆盖现有候选');
} finally {
  await rm(directory, { recursive: true, force: true });
}
