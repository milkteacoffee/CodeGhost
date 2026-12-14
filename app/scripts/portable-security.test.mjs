import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createPortableRuntimeManifest, maskRustTestItems, scanDirectory, scanSecretContent, stagePortableRuntime } from './portable-security.mjs';

const testRoot = await mkdtemp(join(tmpdir(), 'codeghost-portable-security-'));

async function write(root, path, content) {
  const file = join(root, path);
  await mkdir(resolve(file, '..'), { recursive: true });
  await writeFile(file, content);
}

test.after(async () => rm(testRoot, { recursive: true, force: true }));

test('运行时清单跟随启动器依赖并拒绝测试、配置和越界依赖', async () => {
  const app = join(testRoot, 'manifest-app');
  await write(app, 'scripts/headless-run.mjs', [
    "import './node-command-bridge.mjs';",
    "async function loadTsModule(target) { return import(target); }",
    "loadTsModule('src/api/headless.ts');",
    "loadTsModule('src/api/executionFailure.ts');",
  ].join('\n'));
  await write(app, 'scripts/node-command-bridge.mjs', "export { inspectCode } from './native-code-bridge.mjs';\n");
  await write(app, 'scripts/native-code-bridge.mjs', 'export const inspectCode = () => true;\n');
  await write(app, 'scripts/native-refactor-bridge.mjs', 'export const refactor = () => true;\n');
  await write(app, 'scripts/headless-request.mjs', 'export const request = () => true;\n');
  await write(app, 'scripts/ignored.test.mjs', "import '../../.env';\n");
  await write(app, 'src/api/headless.ts', "import { result } from './runtime';\nexport const run = result;\n");
  await write(app, 'src/api/runtime.ts', "import config from '../data/config.json';\nexport const result = config.value;\n");
  await write(app, 'src/data/config.json', '{"value":"ok"}\n');
  await write(app, 'src/data/ignored.fixture.ts', "import '../../.env';\n");
  await write(app, 'src/api/executionFailure.ts', 'export const failure = false;\n');

  const manifest = await createPortableRuntimeManifest(app);
  assert.deepEqual(manifest.files, [
    'scripts/headless-run.mjs',
    'scripts/native-code-bridge.mjs',
    'scripts/node-command-bridge.mjs',
    'src/api/executionFailure.ts',
    'src/api/headless.ts',
    'src/api/runtime.ts',
    'src/data/config.json',
  ]);
  await write(app, 'src/api/headless.ts', "import '../../../.env';\n");
  await assert.rejects(() => createPortableRuntimeManifest(app), /escapes the application source roots/);
  await write(app, 'src/api/headless.ts', "import './sample.test';\n");
  await write(app, 'src/api/sample.test.ts', 'export const sample = true;\n');
  await assert.rejects(() => createPortableRuntimeManifest(app), /excluded by policy/);
  await write(app, 'src/api/headless.ts', "import './runtime';\nexport const run = result;\n");
  const target = join(testRoot, 'staged-runtime');
  const staged = await stagePortableRuntime(app, target);
  assert.ok(staged.files.includes('src/api/headless.ts'));
  assert.equal(await readFile(join(target, 'scripts/ignored.test.mjs')).then(() => true, () => false), false);
  assert.equal(await readFile(join(target, 'src/data/ignored.fixture.ts')).then(() => true, () => false), false);
  const stagedManifest = JSON.parse(await readFile(join(target, 'portable-runtime-manifest.json'), 'utf8'));
  assert.deepEqual(stagedManifest.files, staged.files);
  assert.equal((await readFile(join(target, 'portable-runtime-manifest.json'), 'utf8')).endsWith('\n'), true);
  const protectedTarget = join(testRoot, 'protected-runtime');
  await write(protectedTarget, 'scripts/headless-run.mjs', 'preserved');
  await assert.rejects(() => stagePortableRuntime(app, protectedTarget), /already exists|EEXIST/);
  assert.equal(await readFile(join(protectedTarget, 'scripts/headless-run.mjs'), 'utf8'), 'preserved');
});

test('运行时清单拒绝导入的凭据资源，且 staging 不创建候选文件', async () => {
  const app = join(testRoot, 'credential-resource-app');
  await write(app, 'scripts/headless-run.mjs', "import '../src/data/credentials.json';\\n");
  await write(app, 'src/data/credentials.json', '{"placeholder":"fixture-only"}\\n');
  const target = join(testRoot, 'credential-resource-target');

  await assert.rejects(() => createPortableRuntimeManifest(app), /excluded by policy/);
  await assert.rejects(() => stagePortableRuntime(app, target), /excluded by policy/);
  assert.equal(await readFile(join(target, 'src/data/credentials.json')).then(() => true, () => false), false);
});

test('运行时依赖路径经过目录 junction 时失败关闭', async () => {
  const app = join(testRoot, 'linked-app');
  const external = join(testRoot, 'linked-external');
  await write(app, 'scripts/headless-run.mjs', "import './linked/bridge.mjs';\\nasync function loadTsModule(target) { return import(target); }\\nloadTsModule('src/api/headless.ts');\\n");
  await write(app, 'src/api/headless.ts', 'export const ready = true;\\n');
  await write(external, 'bridge.mjs', 'export const linked = true;\\n');
  await symlink(external, join(app, 'scripts/linked'), 'junction');
  await assert.rejects(() => createPortableRuntimeManifest(app), /symbolic link/);
});

test('扫描报告仅包含位置和类别，不包含测试密钥值', () => {
  const marker = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef';
  const findings = scanSecretContent(`const payload = '${marker}';`, 'src/api/example.ts');
  assert.deepEqual(findings, [{ path: 'src/api/example.ts', line: 1, category: 'provider-key' }]);
  assert.equal(JSON.stringify(findings).includes(marker), false);
  const unquoted = scanSecretContent(`API_KEY=${'A7kP9mQ2xR5vN8cT1bD4fG6hJ3lZ0wYq'}`, 'src/api/example.ts');
  assert.deepEqual(unquoted, [{ path: 'src/api/example.ts', line: 1, category: 'high-entropy-assignment' }]);
});

test('扫描器屏蔽带字符串、注释和嵌套块的 Rust cfg(test) 项', () => {
  const source = [
    'pub fn production() {}',
    '#[cfg(test)]',
    'mod tests {',
    '  const MESSAGE: &str = "nested } #\" text";',
    '  /* outer { /* inner } */ still test */',
    '  fn fixture() { let _ = r###" } nested { "###; }',
    '}',
  ].join('\n');
  const masked = maskRustTestItems(source);
  assert.equal(masked.slice(0, source.indexOf('#[cfg(test)]')), 'pub fn production() {}\n');
  assert.equal(masked.replace(/[^\n]/g, ''), source.replace(/[^\n]/g, ''));
  assert.equal(masked.includes('nested } #'), false);
});

test('目录扫描拒绝本地凭据文件名并允许示例 env 文件名', async () => {
  const app = join(testRoot, 'scan-app');
  await write(app, 'src/.env.production', 'harmless placeholder text\n');
  await write(app, 'src/.env.example', 'API_KEY=replace-with-local-value\n');
  const findings = await scanDirectory(app);
  assert.deepEqual(findings, [{ path: 'src/.env.production', line: 1, category: 'sensitive-filename' }]);
});

test('生产源码扫描拒绝非忽略输入中的密钥文件名和符号链接', async () => {
  const app = join(testRoot, 'production-app');
  await write(app, 'src/index.ts', 'export const ready = true;\\n');
  await write(app, 'src/nested/.env.production', 'local-only\\n');
  await mkdir(join(app, 'src-tauri', 'src'), { recursive: true });
  await mkdir(join(app, 'scripts'), { recursive: true });
  await write(app, 'scripts/headless-run.mjs', "import './headless-request.mjs';\\n");
  await write(app, 'scripts/headless-request.mjs', 'export const ready = true;\\n');
  await write(app, 'package.json', '{"type":"module"}\\n');
  await write(app, 'vite.config.ts', 'export default {};\\n');
  await write(app, 'package-portable.ps1', '');
  await write(app, 'publish-portable.ps1', '');
  await write(app, 'src-tauri/build.rs', 'fn main() {}\\n');
  await write(app, 'src-tauri/Cargo.toml', '[package]\\n');
  await write(app, 'src-tauri/tauri.conf.json', '{}\\n');
  await write(app, 'portable-launcher/launcher.manifest', '<assembly>sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef</assembly>');
  const findings = await (await import('./portable-security.mjs')).scanFileList(app, ['src/index.ts']);
  const result = spawnSync(process.execPath, [resolve('scripts/portable-security.mjs'), 'scan-production', app], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('src/nested/.env.production:1 category=sensitive-filename'));
  assert.ok(result.stderr.includes('portable-launcher/launcher.manifest:1 category=provider-key'));
  assert.equal(result.stderr.includes('local-only'), false);
});

test('目录扫描检测 SVG 图标中的凭据内容', async () => {
  const app = join(testRoot, 'svg-scan-app');
  const marker = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef';
  await write(app, 'icon.svg', `<svg><text>${marker}</text></svg>\n`);
  const findings = await scanDirectory(app);
  assert.deepEqual(findings, [{ path: 'icon.svg', line: 1, category: 'provider-key' }]);
  assert.equal(JSON.stringify(findings).includes(marker), false);
});

test('二进制和 UTF-16 文件扫描只打印脱敏类别', async () => {
  const app = join(testRoot, 'binary-app');
  const marker = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef';
  const utf16 = Buffer.from(marker, 'utf16le');
  const binary = Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.from(marker, 'latin1')]);
  await mkdir(app, { recursive: true });
  await writeFile(join(app, 'client.exe'), Buffer.concat([utf16, Buffer.from([0]), binary]));
  const result = spawnSync(process.execPath, [resolve('scripts/portable-security.mjs'), 'scan-directory', app], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /client\.exe:1 category=provider-key/);
  assert.equal(result.stderr.includes(marker), false);
});
