import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('版本历史从真实隔离 Git 生成，类别、中文说明和独占输出边界不降级', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeghost-version-'));
  try {
    const scripts = join(root, 'app', 'scripts'), data = join(root, 'app', 'src', 'data');
    const candidate = join(root, '.dgb-local', 'frontend-candidates', 'build-test');
    await mkdir(scripts, { recursive: true }); await mkdir(data, { recursive: true }); await mkdir(candidate, { recursive: true });
    const script = join(scripts, 'generate-version-history.mjs');
    const originalScript = fileURLToPath(new URL('./generate-version-history.mjs', import.meta.url));
    await copyFile(originalScript, script);
    const environment = { ...process.env, CODEGHOST_PORTABLE_REPOSITORY_ROOT: root, GIT_CEILING_DIRECTORIES: dirname(root),
      GIT_CONFIG_GLOBAL: join(root, 'no-global-config'), GIT_CONFIG_SYSTEM: join(root, 'no-system-config') };
    const git = args => {
      const result = spawnSync('git', ['-c', 'user.name=CodeGhost fixture', '-c', 'user.email=fixture@invalid', ...args],
        { cwd: root, env: environment, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr); return result.stdout;
    };
    const run = args => spawnSync(process.execPath, [args.length ? originalScript : script, ...args], { cwd: root, env: environment, encoding: 'utf8', windowsHide: true });
    const output = join(candidate, 'history.ts');
    const absentGit = run(['--output', output]); assert.equal(absentGit.status, 0, absentGit.stderr);
    assert.match(await readFile(output, 'utf8'), /初始版本/); await rm(output);
    git(['init', '-b', 'main']);
    const noCommits = run(['--output', output]); assert.equal(noCommits.status, 0, noCommits.stderr); await rm(output);
    for (const [index, subject] of ['CodeGhost 初始版本', 'perf: 优化本地构建', 'refactor: 重构隔离目录',
      'security: 加固归档校验', 'style: 调整版本布局', 'fix: 修复版本记录', 'docs: 仅文档更新', '功能：支持完整便携包'].entries()) {
      await writeFile(join(root, 'version-notes.txt'), String(index)); git(['add', 'version-notes.txt']); git(['commit', '-m', subject]);
    }
    const passed = run(['--output', output]); assert.equal(passed.status, 0, passed.stderr);
    const payload = await readFile(output, 'utf8');
    for (const category of ['性能', '重构', '安全', '体验', '修复', '功能']) assert.ok(payload.includes('"category": "' + category + '"'));
    assert.ok(!payload.includes('仅文档更新'));
    assert.notEqual(run(['--output', output]).status, 0);
    for (const args of [['wrong'], ['--output'], ['--output', output, 'extra'], ['--output', join(root, 'escape.ts')]]) {
      assert.notEqual(run(args).status, 0);
    }
    const normal = run([]); assert.equal(normal.status, 0, normal.stderr);
    assert.match(await readFile(join(data, 'versionHistory.generated.ts'), 'utf8'), /完整便携包/);
    await writeFile(join(root, 'version-notes.txt'), 'unlocalized'); git(['add', 'version-notes.txt']); git(['commit', '-m', 'feat: Unlocalized fixture']);
    const invalid = run(['--output', join(candidate, 'rejected.ts')]);
    assert.notEqual(invalid.status, 0); assert.match(invalid.stderr, /缺少中文说明/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('四段版本切换保留历史、跳过文档并拒绝错误锚或降级', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeghost-version-policy-'));
  try {
    const scripts = join(root, 'app', 'scripts');
    const candidate = join(root, '.dgb-local', 'frontend-candidates', 'version-policy');
    await mkdir(scripts, { recursive: true }); await mkdir(candidate, { recursive: true });
    const script = join(scripts, 'generate-version-history.mjs');
    await copyFile(fileURLToPath(new URL('./generate-version-history.mjs', import.meta.url)), script);
    const env = { ...process.env, CODEGHOST_PORTABLE_REPOSITORY_ROOT: root, GIT_CEILING_DIRECTORIES: dirname(root),
      GIT_CONFIG_GLOBAL: join(root, 'absent-global'), GIT_CONFIG_SYSTEM: join(root, 'absent-system') };
    const git = args => {
      const result = spawnSync('git', ['-c', 'user.name=版本夹具', '-c', 'user.email=fixture@invalid', ...args],
        { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 10000 });
      assert.equal(result.status, 0, result.stderr); return result.stdout.trim();
    };
    git(['init', '-b', 'main']); git(['add', 'app/scripts/generate-version-history.mjs']); git(['commit', '-m', '初始版本']);
    const baseline = git(['rev-parse', 'HEAD']);
    const policyPath = join(root, 'app', 'version-policy.json');
    const policy = { schemaVersion: 1, baselineCommit: baseline, baselineVersion: '0.0.0.1', nextVersion: '0.0.1.0' };
    await writeFile(policyPath, JSON.stringify(policy)); git(['add', 'app/version-policy.json']); git(['commit', '-m', '体验(桌面): 重做工作台']);
    git(['commit', '--allow-empty', '-m', '文档: 记录交付']);
    let index = 0;
    const run = () => spawnSync(process.execPath, [script, '--output', join(candidate, 'history-' + (++index) + '.ts')],
      { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(run().status, 0);
    const first = await readFile(join(candidate, 'history-1.ts'), 'utf8');
    assert.match(first, /"version": "v0\.0\.1\.0"/); assert.match(first, /"version": "v0\.0\.0\.1"/);
    assert.doesNotMatch(first, /"version": "v0\.0\.0\.2"/);
    git(['commit', '--allow-empty', '-m', '修复: 修复演示']); assert.equal(run().status, 0);
    assert.match(await readFile(join(candidate, 'history-2.ts'), 'utf8'), /"version": "v0\.0\.1\.1"/);
    const anchor = git(['rev-parse', 'HEAD']);
    const milestone = { baselineCommit: anchor, baselineVersion: '0.0.1.1', nextVersion: '0.0.2.0' };
    await writeFile(policyPath, JSON.stringify({ ...policy, milestones: [milestone] }));
    git(['add', 'app/version-policy.json']); git(['commit', '-m', '体验(界面): 升级新视觉']);
    git(['commit', '--allow-empty', '-m', '文档: 发布回执']);
    assert.equal(run().status, 0);
    const upgraded = await readFile(join(candidate, 'history-3.ts'), 'utf8');
    for (const version of ['0.0.2.0', '0.0.1.1', '0.0.1.0', '0.0.0.1']) {
      assert.ok(upgraded.includes('"version": "v' + version + '"'), version);
    }
    git(['commit', '--allow-empty', '-m', '修复: 保留原有主题']);
    assert.equal(run().status, 0);
    assert.match(await readFile(join(candidate, 'history-4.ts'), 'utf8'), /"version": "v0\.0\.2\.1"/);
    const nextMilestone = { baselineCommit: git(['rev-parse', 'HEAD']), baselineVersion: '0.0.2.1', nextVersion: '0.0.3.0' };
    await writeFile(policyPath, JSON.stringify({ ...policy, milestones: [milestone, nextMilestone] }));
    git(['add', 'app/version-policy.json']); git(['commit', '-m', '体验(起步): 先准备需求再执行']);
    assert.equal(run().status, 0);
    const third = await readFile(join(candidate, 'history-5.ts'), 'utf8');
    for (const version of ['0.0.3.0', '0.0.2.1', '0.0.2.0', '0.0.1.1', '0.0.1.0', '0.0.0.1']) {
      assert.ok(third.includes('"version": "v' + version + '"'), version);
    }
    const invalidMilestones = [null, false, {}, [null], [[]],
      [{ ...milestone, baselineCommit: '0'.repeat(40) }],
      [{ ...milestone, baselineCommit: baseline }],
      [{ ...milestone, baselineVersion: '0.0.1.0' }],
      [{ ...milestone, nextVersion: '0.0.1.1' }],
      [{ ...milestone, nextVersion: '0.0.0.9' }],
      [{ ...milestone, nextVersion: '0.0.2.65536' }],
      [milestone, milestone]];
    for (const milestones of invalidMilestones) {
      await writeFile(policyPath, JSON.stringify({ ...policy, milestones }));
      assert.notEqual(run().status, 0, JSON.stringify(milestones));
    }
    for (const override of [{ nextVersion: '0.0.0.1' }, { nextVersion: '0.0.0.0' }, { nextVersion: '0.0.1.65536' },
      { nextVersion: '0.0.1.65535' }, { nextVersion: '0.0.bad.1' }, { baselineCommit: 'bad' }, { baselineCommit: '0'.repeat(40) }, { baselineVersion: '0.0.0.7' }, { schemaVersion: 2 }]) {
      await writeFile(policyPath, JSON.stringify({ ...policy, ...override }));
      assert.notEqual(run().status, 0, JSON.stringify(override));
    }
    for (const invalid of [null, false, [], 'invalid']) {
      await writeFile(policyPath, JSON.stringify(invalid));
      const rejected = run();
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /版本策略格式/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
