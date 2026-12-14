import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = path.resolve(root, '.dgb-local');
mkdirSync(local, { recursive: true });
const stage = mkdtempSync(path.join(local, 'native-checkpoint-'));
const target = process.env.CARGO_TARGET_DIR || path.join(local, 'native-checkpoint-target');
try {
  const files = execFileSync('git', ['ls-files', '-z', '--', 'app/src-tauri', 'app/portable-launcher/src',
    'app/src/data/versionHistory.generated.ts', 'app/src/data/textExtensions.json'],
    { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  for (const name of files.split('\0').filter(Boolean)) {
    const dest = path.resolve(stage, name);
    assert.ok(dest.startsWith(stage + path.sep));
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(path.join(root, name), dest);
  }
  const crate = path.join(stage, 'app/src-tauri');
  mkdirSync(path.join(crate, 'icons'), { recursive: true });
  for (const icon of ['icon.ico', 'icon.png']) {
    copyFileSync(path.join(root, 'app/src-tauri/icons', icon), path.join(crate, 'icons', icon));
  }
  appendFileSync(path.join(crate, 'src/persistent_kv_tests.rs'), '\ninclude!("./checkpoint_probe.rs");\n');
  copyFileSync(path.join(root, 'tools/checkpoint_probe.rs'), path.join(crate, 'src/checkpoint_probe.rs'));
  const cargo = spawnSync('cargo', ['test', '--locked', '--offline', '--lib', '--no-default-features',
    '--target-dir', path.resolve(target), 'persistent_kv', '--', '--test-threads=2'],
    { cwd: crate, windowsHide: true, encoding: 'utf8', timeout: 900000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, CG_TEST_APP_DIR: path.join(root, 'app') } });
  if (cargo.status !== 0) console.error(cargo.stderr.slice(-3500), cargo.stdout.slice(-1400));
  assert.equal(cargo.status, 0);
  assert.match(cargo.stdout, /native_checkpoint_process_race \.\.\. ok/);
  assert.match(cargo.stdout, /native_checkpoint_typescript_roundtrip \.\.\. ok/);
  console.log(cargo.stdout.trim().split('\n').at(-1));
} finally {
  assert.equal(realpathSync(stage), stage);
  assert.equal(path.dirname(stage), local);
  rmSync(stage, { recursive: true, maxRetries: 3 });
}
