import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('公开版本由随包策略生成，Git 只提供构建身份，隔离输出不可覆盖', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeghost-version-'));
  try {
    const scripts = join(root, 'app', 'scripts'), data = join(root, 'app', 'src', 'data');
    const candidate = join(root, '.dgb-local', 'frontend-candidates', 'build-test');
    await mkdir(scripts, { recursive: true }); await mkdir(data, { recursive: true }); await mkdir(candidate, { recursive: true });
    const script = join(scripts, 'generate-version-history.mjs');
    const policy = { schemaVersion: 1, sourceVersion: '0.0.6.2', sourceDate: '2026-12-14', sourceTitle: '订阅网关与模型目录' };
    await writeFile(join(root, 'app', 'version-policy.json'), JSON.stringify(policy));
    const originalScript = fileURLToPath(new URL('./generate-version-history.mjs', import.meta.url));
    await copyFile(originalScript, script);
    const environment = { ...process.env, CODEGHOST_PORTABLE_REPOSITORY_ROOT: root, GIT_CEILING_DIRECTORIES: dirname(root),
      GIT_CONFIG_GLOBAL: join(root, 'no-global-config'), GIT_CONFIG_SYSTEM: join(root, 'no-system-config') };
    const git = args => {
      const result = spawnSync('git', ['-c', 'user.name=CodeGhost fixture', '-c', 'user.email=fixture@invalid', ...args],
        { cwd: root, env: environment, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr); return result.stdout;
    };
    const run = args => spawnSync(process.execPath, [script, ...args], { cwd: root, env: environment, encoding: 'utf8', windowsHide: true });
    const output = join(candidate, 'history.ts');
    const absentGit = run(['--output', output]); assert.equal(absentGit.status, 0, absentGit.stderr);
    const archive = await readFile(output, 'utf8');
    assert.match(archive, /订阅网关与模型目录/);
    assert.match(archive, /BUILD_COMMIT = "unknown"/);
    await rm(output);
    git(['init', '-b', 'main']);
    const noCommits = run(['--output', output]); assert.equal(noCommits.status, 0, noCommits.stderr); await rm(output);
    await writeFile(join(root, 'version-notes.txt'), 'fixture');
    git(['add', 'version-notes.txt', 'app/version-policy.json']);
    git(['commit', '-m', '功能：内部构建记录']);
    git(['commit', '--allow-empty', '-m', '文档：仅文档更新']);
    const passed = run(['--output', output]); assert.equal(passed.status, 0, passed.stderr);
    const payload = await readFile(output, 'utf8');
    assert.ok(payload.includes('BUILD_COMMIT = "' + git(['rev-parse', '--short=8', 'HEAD']).trim() + '"'));
    assert.match(payload, /BUILD_DIRTY = false/);
    assert.match(payload, /"version": "v0\.0\.6\.2"/);
    assert.match(payload, /订阅网关与模型目录/);
    assert.doesNotMatch(payload, /内部构建记录|仅文档更新/);
    assert.notEqual(run(['--output', output]).status, 0);
    for (const args of [['wrong'], ['--output'], ['--output', output, 'extra'], ['--output', join(root, 'escape.ts')]]) {
      assert.notEqual(run(args).status, 0);
    }
    const normal = run([]); assert.equal(normal.status, 0, normal.stderr);
    assert.equal(await readFile(join(data, 'versionHistory.generated.ts'), 'utf8'), payload);
    await writeFile(join(root, 'version-notes.txt'), 'dirty');
    const dirty = join(candidate, 'dirty.ts');
    assert.equal(run(['--output', dirty]).status, 0);
    assert.match(await readFile(dirty, 'utf8'), /BUILD_DIRTY = true/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('公开版本策略拒绝非法版本、日期、缺少中文说明及旧仓历史锚点', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeghost-version-policy-'));
  try {
    const scripts = join(root, 'app', 'scripts');
    await mkdir(scripts, { recursive: true });
    const script = join(scripts, 'generate-version-history.mjs');
    await copyFile(fileURLToPath(new URL('./generate-version-history.mjs', import.meta.url)), script);
    const policy = { schemaVersion: 1, sourceVersion: '0.0.6.2', sourceDate: '2026-12-14', sourceTitle: '网关更新' };
    for (const invalid of [null, false, [], { schemaVersion: 1, baselineCommit: '0'.repeat(40), nextVersion: '0.0.1.0' },
      ...['0.0.0.0', '0.0.65536.0', '0.1', '0.0.01.2', '0.0.bad.1', null].map(sourceVersion => ({ ...policy, sourceVersion })),
      { ...policy, schemaVersion: 2 }, { ...policy, sourceDate: '2026-02-30' }, { ...policy, sourceDate: 'bad' },
      { ...policy, sourceTitle: 'English only' }, { ...policy, sourceTitle: '' }]) {
      await writeFile(join(root, 'app', 'version-policy.json'), JSON.stringify(invalid));
      const rejected = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000 });
      assert.notEqual(rejected.status, 0, JSON.stringify(invalid));
      assert.match(rejected.stderr, /版本策略格式/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
