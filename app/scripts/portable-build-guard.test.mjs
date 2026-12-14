import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyPortableBuildEnvironment } from './portable-build-guard.mjs';

const app = await mkdtemp(join(tmpdir(), 'codeghost-build-guard-'));
const candidates = join(app, '.dgb-local', 'frontend-candidates');
const candidate = join(candidates, 'build-test');
const frontend = join(candidate, 'frontend');

test.after(async () => {
  await rm(app, { recursive: true, force: true });
  await rm(candidates, { recursive: true, force: true });
});

test('仅隔离候选目录中的无命中前端可写入构建凭证', async () => {
  await mkdir(frontend, { recursive: true });
  await writeFile(join(frontend, 'index.html'), '<main>candidate</main>');
  const result = await verifyPortableBuildEnvironment({
    CODEGHOST_PORTABLE_BUILD_CONTEXT: '1',
    CODEGHOST_PORTABLE_REPOSITORY_ROOT: app,
    CODEGHOST_PORTABLE_FRONTEND_DIST: frontend,
  }, app);
  assert.deepEqual(result, { ok: true });
  assert.equal(await readFile(join(candidate, 'portable-build-verified'), 'utf8'), 'verified');
});

test('拒绝仓库旧 dist、缺少授权标记和含凭据样式的候选', async () => {
  const oldDist = join(app, 'dist');
  await mkdir(oldDist, { recursive: true });
  const noMarker = await verifyPortableBuildEnvironment({ CODEGHOST_PORTABLE_FRONTEND_DIST: frontend }, app);
  assert.equal(noMarker.ok, false);
  const outside = await verifyPortableBuildEnvironment({
    CODEGHOST_PORTABLE_BUILD_CONTEXT: '1',
    CODEGHOST_PORTABLE_FRONTEND_DIST: oldDist,
  }, app);
  assert.equal(outside.ok, false);
  await writeFile(join(frontend, 'bundle.js'), "const payload = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef';");
  const blocked = await verifyPortableBuildEnvironment({
    CODEGHOST_PORTABLE_BUILD_CONTEXT: '1',
    CODEGHOST_PORTABLE_REPOSITORY_ROOT: app,
    CODEGHOST_PORTABLE_FRONTEND_DIST: frontend,
  }, app);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.findings[0].category, 'provider-key');
  assert.equal(JSON.stringify(blocked.findings).includes('sk-proj-'), false);
});

test('缺失、错误名称及外部目录不生成凭证，CLI 失败状态可观测', async () => {
  const environment = { CODEGHOST_PORTABLE_BUILD_CONTEXT: '1', CODEGHOST_PORTABLE_REPOSITORY_ROOT: app };
  assert.equal((await verifyPortableBuildEnvironment(environment, app)).ok, false);
  const wrong = join(candidate, 'not-frontend'); await mkdir(wrong);
  assert.equal((await verifyPortableBuildEnvironment({ ...environment, CODEGHOST_PORTABLE_FRONTEND_DIST: wrong }, app)).ok, false);
  const external = await mkdtemp(join(tmpdir(), 'codeghost-guard-outside-'));
  try {
    assert.equal((await verifyPortableBuildEnvironment({ ...environment, CODEGHOST_PORTABLE_FRONTEND_DIST: external }, app)).ok, false);
    const script = fileURLToPath(new URL('./portable-build-guard.mjs', import.meta.url));
    for (const values of [{}, { ...environment, CODEGHOST_PORTABLE_FRONTEND_DIST: frontend }, { ...environment, CODEGHOST_PORTABLE_FRONTEND_DIST: join(app, 'missing') }]) {
      const result = spawnSync(process.execPath, [script], { cwd: app, env: { SystemRoot: process.env.SystemRoot, ...values }, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 1); assert.match(result.stderr, /blocked/);
    }
  } finally { await rm(external, { recursive: true, force: true }); }
});

test('候选根 junction 被拒绝，CLI 干净候选只生成一次凭证', async () => {
  const repository = await mkdtemp(join(tmpdir(), 'codeghost-guard-cli-'));
  const external = await mkdtemp(join(tmpdir(), 'codeghost-guard-link-'));
  const isolated = join(repository, '.dgb-local', 'frontend-candidates');
  const script = fileURLToPath(new URL('./portable-build-guard.mjs', import.meta.url));
  try {
    const missing = { CODEGHOST_PORTABLE_BUILD_CONTEXT: '1', CODEGHOST_PORTABLE_REPOSITORY_ROOT: repository, CODEGHOST_PORTABLE_FRONTEND_DIST: frontend };
    assert.match((await verifyPortableBuildEnvironment(missing, repository)).reason, /unavailable/);
    await mkdir(join(repository, '.dgb-local'));
    await symlink(external, isolated, process.platform === 'win32' ? 'junction' : 'dir');
    assert.match((await verifyPortableBuildEnvironment(missing, repository)).reason, /symbolic link/);
    await rm(isolated);
    const clean = join(isolated, 'build-clean', 'frontend');
    await mkdir(clean, { recursive: true });
    await writeFile(join(clean, 'index.html'), '<main>clean fixture</main>');
    const environment = { SystemRoot: process.env.SystemRoot, ...missing, CODEGHOST_PORTABLE_FRONTEND_DIST: clean };
    const passed = spawnSync(process.execPath, [script], { cwd: repository, env: environment, encoding: 'utf8', windowsHide: true });
    assert.equal(passed.status, 0, passed.stderr); assert.match(passed.stdout, /passed/);
    const repeated = spawnSync(process.execPath, [script], { cwd: repository, env: environment, encoding: 'utf8', windowsHide: true });
    assert.equal(repeated.status, 1); assert.match(repeated.stderr, /verification failed/);
  } finally { await rm(repository, { recursive: true, force: true }); await rm(external, { recursive: true, force: true }); }
});
