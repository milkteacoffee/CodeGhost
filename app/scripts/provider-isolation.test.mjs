import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createFrontendCandidate } from './frontend-candidate.mjs';
import { scanDirectory } from './portable-security.mjs';

const app = resolve(import.meta.dirname, '..');
const source = relative => readFile(join(app, relative), 'utf8');

test('release Tauri identifier differs from development without copying profile data', async () => {
  const evidence = resolve(app, '../.dgb-local/provider-isolation-20261028/config-fixtures');
  await mkdir(evidence, { recursive: true });
  const fixture = await mkdtemp(join(evidence, '含空格 '));
  const candidate = await createFrontendCandidate(fixture);
  const release = JSON.parse(await readFile(candidate.config, 'utf8'));
  const development = JSON.parse(await source('src-tauri/tauri.conf.json'));
  assert.equal(release.identifier, 'com.codeghost.app');
  assert.equal(development.identifier, 'com.codeghost.dev');
  assert.notEqual(release.identifier, development.identifier);
  assert.equal(release.app, undefined);
});

test('native storage, API/MCP credentials, account and GUI use the same compile-time identity', async () => {
  const [identity, vault, account, locks, entry, persistence] = await Promise.all([
    source('src-tauri/src/app_identity.rs'), source('src-tauri/src/secrets.rs'),
    source('src-tauri/src/account.rs'), source('src-tauri/src/workspace_lock.rs'),
    source('src-tauri/src/lib.rs'), source('src-tauri/src/persistent_kv.rs'),
  ]);
  assert.match(identity, /#\[cfg\(not\(debug_assertions\)\)\]\s+pub const IDENTIFIER: &str = RELEASE_IDENTIFIER/);
  assert.match(vault, /const SERVICE: &str = crate::app_identity::IDENTIFIER/);
  assert.match(account, /const TOKEN_SERVICE: &str = crate::app_identity::ACCOUNT_SERVICE/);
  assert.match(locks, /crate::app_identity::data_root\(&root\)/);
  assert.match(entry, /app_identity::validate_identifier\(&app.config\(\).identifier\)\?/);
  assert.match(persistence, /app_local_data_dir\(\)/);
  assert.doesNotMatch(vault + account + locks, /com\.codeghost\.dev/);
});

test('compile-time identity passes debug and optimized-release tests without a system vault', async () => {
  const evidence = resolve(app, '../.dgb-local/provider-isolation-20261028');
  await mkdir(evidence, { recursive: true });
  for (const profile of ['dev', 'release']) {
    const binary = join(evidence, 'identity-' + profile + '-regression.exe');
    const args = ['--edition', '2021', '--test', join(app, 'src-tauri/src/app_identity.rs'), '-o', binary];
    if (profile === 'release') args.unshift('-C', 'debug-assertions=no');
    const built = spawnSync('rustc', args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.equal(built.status, 0, built.stderr);
    const result = spawnSync(binary, [], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    await writeFile(join(evidence, 'identity-' + profile + '.log'), result.stdout + result.stderr);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /3 passed/);
  }
});

test('provider directory is explicitly described as support, not configured connections', async () => {
  const [catalog, modal] = await Promise.all([source('src/data/providers.ts'), source('src/components/ModalModels.tsx')]);
  assert.doesNotMatch(catalog, /on:\s*true/);
  assert.match(modal, /支持接入的供应商目录，不代表已经配置/);
  assert.match(modal, /configured\[p.id\]\s*\?\s*'已配置 API Key'\s*:\s*'未配置 API Key'/);
});

test('packaging rejects copied runtime profiles even without recognizable API keys', async () => {
  const evidence = resolve(app, '../.dgb-local/provider-isolation-20261028/profile-fixtures');
  await mkdir(evidence, { recursive: true });
  for (const name of ['persistent-kv/codeghost__provider-config__v1.json',
    'EBWebView/Default/Preferences', 'WebView2/Preferences', 'Local Storage/data',
    'codeghost.provider-config.v1.json', 'codeghost__prefs__v1.json']) {
    const fixture = await mkdtemp(join(evidence, 'profile-'));
    const target = join(fixture, name);
    await mkdir(resolve(target, '..'), { recursive: true });
    await writeFile(target, '{"fixture":"not-a-secret"}');
    const findings = await scanDirectory(fixture);
    assert.ok(findings.some(item => item.category === 'sensitive-filename'), name);
  }
  const clean = await mkdtemp(join(evidence, 'clean-'));
  await writeFile(join(clean, 'providers.ts'), 'export const PROVIDERS = [];');
  assert.deepEqual(await scanDirectory(clean), []);
});
