import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  createPortableBuildCandidate,
  createPortableBuildSnapshot,
  getPortableBuildSourceState,
  verifyPortableBuildConfiguration,
  verifyPortableBuildSnapshot,
} from './portable-build-source.mjs';

const repository = await mkdtemp(join(tmpdir(), 'codeghost-portable-source-'));
const appRoot = join(repository, 'app');

test('portable snapshots include standard Skill sources and detect later edits', async () => {
  const isolated = await mkdtemp(join(tmpdir(), 'codeghost-skill-snapshot-'));
  const isolatedApp = join(isolated, 'app');
  try {
    await mkdir(join(isolatedApp, 'skills', 'fixture-skill'), { recursive: true });
    const document = '---\nname: fixture-skill\ndescription: fixture\n---\n\noriginal\n';
    await writeFile(join(isolatedApp, 'skills', 'fixture-skill', 'SKILL.md'), document);
    const initialized = spawnSync('git', ['init', '-q', isolated], { encoding: 'utf8', windowsHide: true });
    assert.equal(initialized.status, 0, initialized.stderr);
    const candidate = await createPortableBuildCandidate(isolated);
    const snapshot = await createPortableBuildSnapshot(isolatedApp, candidate.sourceDirectory);
    assert.equal(snapshot.files, 1);
    assert.equal(await readFile(join(candidate.sourceDirectory, 'app/skills/fixture-skill/SKILL.md'), 'utf8'), document);
    await writeFile(join(isolatedApp, 'skills/fixture-skill/SKILL.md'), document + 'changed\n');
    const changed = await createPortableBuildSnapshot(isolatedApp, join(isolated, 'second-snapshot'));
    assert.notEqual(changed.sha256, snapshot.sha256);
  } finally { await rm(isolated, { recursive: true, force: true }); }
});

function git(args) {
  const result = spawnSync('git', ['-C', repository, ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test.after(async () => rm(repository, { recursive: true, force: true }));

test('dirty and untracked source is snapshotted, while HEAD and input hashes detect in-build changes', async () => {
  await mkdir(join(appRoot, 'src'), { recursive: true });
  await mkdir(join(appRoot, 'scripts'), { recursive: true });
  await mkdir(join(appRoot, 'src-tauri'), { recursive: true });
  await writeFile(join(appRoot, 'src', 'main.ts'), 'export const value = 1;\n');
  await writeFile(join(appRoot, 'package.json'), '{"name":"fixture"}\n');
  await writeFile(join(appRoot, 'src', 'data.json'), '{"value":1}\n');
  await writeFile(join(appRoot, 'src-tauri', 'Cargo.toml'), '[package]\nname="fixture"\n');
  await mkdir(join(appRoot, 'src-tauri', 'src'), { recursive: true });
  await writeFile(join(appRoot, 'src-tauri', 'src', 'secrets.rs'), 'pub fn available() {}\n');
  await mkdir(join(appRoot, 'src-tauri', 'icons'), { recursive: true });
  await writeFile(join(appRoot, 'src-tauri', 'icons', 'icon.svg'), '<svg/>\n');
  await writeFile(join(appRoot, 'src-tauri', 'icons', 'icon.ico'), 'old local icon');
  await writeFile(join(repository, 'rust-toolchain.toml'), 'channel = "stable"\n');
  git(['init', '--quiet']);
  git(['config', 'user.email', 'portable-build@example.test']);
  git(['config', 'user.name', 'Portable Build Test']);
  git(['add', 'app']);
  git(['commit', '--quiet', '-m', 'fixture']);

  const originalCommit = git(['rev-parse', 'HEAD']);
  await writeFile(join(appRoot, 'src', 'main.ts'), 'export const value = 2;\n');
  await writeFile(join(appRoot, 'scripts', 'untracked.mjs'), 'export const localInput = true;\n');
  const state = await getPortableBuildSourceState(repository, appRoot);
  assert.equal(state.commit, originalCommit);
  assert.equal(state.files, 8);
  assert.match(state.sha256, /^[A-F0-9]{64}$/);

  const candidate = await createPortableBuildCandidate(repository);
  const snapshot = await createPortableBuildSnapshot(appRoot, candidate.sourceDirectory);
  const snapshotAppRoot = join(candidate.sourceDirectory, 'app');
  assert.deepEqual(snapshot, { sha256: state.sha256, files: state.files });
  assert.equal(await readFile(join(snapshotAppRoot, 'src', 'main.ts'), 'utf8'), 'export const value = 2;\n');
  assert.equal(await readFile(join(snapshotAppRoot, 'src', 'data.json'), 'utf8'), '{"value":1}\n');
  assert.equal(await readFile(join(snapshotAppRoot, 'src-tauri', 'icons', 'icon.svg'), 'utf8'), '<svg/>\n');
  assert.equal(await readFile(join(snapshotAppRoot, 'src-tauri', 'src', 'secrets.rs'), 'utf8'), 'pub fn available() {}\n');
  assert.equal(await readFile(join(snapshotAppRoot, 'src-tauri', 'icons', 'icon.ico'), 'utf8').then(() => true, () => false), false);
  assert.equal(await readFile(join(snapshotAppRoot, 'scripts', 'untracked.mjs'), 'utf8'), 'export const localInput = true;\n');
  assert.equal(await readFile(join(candidate.sourceDirectory, 'rust-toolchain.toml'), 'utf8'), 'channel = "stable"\n');
  assert.equal(await readFile(join(snapshotAppRoot, 'release', 'CodeGhost.exe'), 'utf8').then(() => true, () => false), false);
  assert.equal(await verifyPortableBuildSnapshot(repository, appRoot, snapshotAppRoot, originalCommit, state.sha256, state.files), true);

  await writeFile(join(appRoot, 'src', 'main.ts'), 'export const value = 3;\n');
  assert.equal(await verifyPortableBuildSnapshot(repository, appRoot, snapshotAppRoot, originalCommit, state.sha256, state.files), false);
  await writeFile(join(appRoot, 'src', 'main.ts'), 'export const value = 2;\n');
  git(['commit', '--allow-empty', '--quiet', '-m', 'advance HEAD']);
  assert.equal(await verifyPortableBuildSnapshot(repository, appRoot, snapshotAppRoot, originalCommit, state.sha256, state.files), false);
});

test('launcher source and standalone build entry are part of the isolated source identity', async () => {
  const previous = await getPortableBuildSourceState(repository, appRoot);
  await mkdir(join(appRoot, 'portable-launcher', 'src'), { recursive: true });
  await writeFile(join(appRoot, 'portable-launcher', 'Cargo.toml'), '[package]\nname="launcher-fixture"\n');
  await writeFile(join(appRoot, 'portable-launcher', 'src', 'main.rs'), 'fn main() {}\n');
  await writeFile(join(appRoot, 'package-single-file.ps1'), 'Write-Output fixture\n');
  const state = await getPortableBuildSourceState(repository, appRoot);
  assert.equal(state.files, previous.files + 3);
  assert.notEqual(state.sha256, previous.sha256);
  const candidate = await createPortableBuildCandidate(repository);
  await createPortableBuildSnapshot(appRoot, candidate.sourceDirectory);
  assert.equal(await readFile(join(candidate.sourceDirectory, 'app', 'portable-launcher', 'src', 'main.rs'), 'utf8'), 'fn main() {}\n');
  assert.equal(await readFile(join(candidate.sourceDirectory, 'app', 'package-single-file.ps1'), 'utf8'), 'Write-Output fixture\n');
});

test('portable configuration rejects project and ancestor build config without probing real user config', async () => {
  const isolated = await mkdtemp(join(tmpdir(), 'codeghost-config-'));
  try {
    const isolatedHome = join(isolated, 'synthetic-home');
    const repositoryRoot = join(isolatedHome, 'workspace');
    const isolatedApp = join(repositoryRoot, 'app');
    await mkdir(join(isolatedApp, 'src-tauri', '.cargo'), { recursive: true });
    await mkdir(join(isolatedHome, '.cargo'), { recursive: true });
    verifyPortableBuildConfiguration(isolatedApp, repositoryRoot, isolatedHome);
    await writeFile(join(isolatedApp, '.npmrc'), 'cache=./local-cache\n');
    assert.throws(() => verifyPortableBuildConfiguration(isolatedApp, repositoryRoot, isolatedHome), /local npm configuration/);
    await rm(join(isolatedApp, '.npmrc'));
    await writeFile(join(isolatedApp, 'src-tauri', '.cargo', 'config.toml'), '[build]\ntarget="x86_64-pc-windows-msvc"\n');
    assert.throws(() => verifyPortableBuildConfiguration(isolatedApp, repositoryRoot, isolatedHome), /project-local Cargo configuration/);
    await rm(join(isolatedApp, 'src-tauri', '.cargo', 'config.toml'));
    await mkdir(join(isolatedApp, 'portable-launcher', '.cargo'), { recursive: true });
    await writeFile(join(isolatedApp, 'portable-launcher', '.cargo', 'config.toml'), '[build]\n');
    assert.throws(() => verifyPortableBuildConfiguration(isolatedApp, repositoryRoot, isolatedHome), /project-local Cargo configuration/);
    await rm(join(isolatedApp, 'portable-launcher', '.cargo', 'config.toml'));
    await writeFile(join(isolatedHome, '.cargo', 'config.toml'), 'opaque user config marker\n');
    assert.throws(() => verifyPortableBuildConfiguration(isolatedApp, repositoryRoot, isolatedHome), /ambient Cargo configuration/);
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
});
