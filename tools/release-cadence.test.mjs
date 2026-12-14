import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseCadenceStatus } from './release-cadence.mjs';

test('修复源码一次提交即待发布，回执与文档不循环触发；异常身份失败关闭', () => {
  const parent = fileURLToPath(new URL('../.dgb-local/official-search-20261102/', import.meta.url));
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(path.join(parent, 'cadence-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const configPath = path.join(root, 'doc/reference/release-cadence.json');
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'fixture@example.test'); git('config', 'user.name', '测试夹具');
    git('commit', '--allow-empty', '-qm', '初始锚');
    const baselineCommit = git('rev-parse', 'HEAD');
    mkdirSync(path.dirname(configPath), { recursive: true });
    const state = { schemaVersion: 2, policy: 'after-fix', baselineCommit, lastDeployment: null };
    const save = () => writeFileSync(configPath, JSON.stringify(state));
    save();
    assert.equal(releaseCadenceStatus(root).policy, 'after-fix');
    assert.equal(releaseCadenceStatus(root).due, false);
    mkdirSync(path.join(root, 'app/src'), { recursive: true });
    writeFileSync(path.join(root, 'app/src/fix.ts'), 'export const fixed = true;');
    git('add', 'app/src/fix.ts'); git('commit', '-qm', '修复源码');
    assert.equal(releaseCadenceStatus(root).due, true);
    assert.equal(releaseCadenceStatus(root).commitsSinceBaseline, 1);
    assert.deepEqual(releaseCadenceStatus(root).productionChanges, ['app/src/fix.ts']);
    state.baselineCommit = git('rev-parse', 'HEAD');
    state.lastDeployment = { sourceCommit: state.baselineCommit, version: '0.0.0.999', sha256: 'a'.repeat(64),
      deployedAt: '2026-11-02T12:00:00Z', receipt: 'doc/archive/fixture.md' };
    save();
    assert.equal(releaseCadenceStatus(root).commitsSinceBaseline, 0);
    writeFileSync(path.join(root, 'doc/reference/receipt.md'), '已发布回执');
    git('add', 'doc/reference/receipt.md'); git('commit', '-qm', '发布回执');
    assert.equal(releaseCadenceStatus(root).commitsSinceBaseline, 1);
    assert.equal(releaseCadenceStatus(root).due, false);
    mkdirSync(path.join(root, 'app/src/__tests__'), { recursive: true });
    writeFileSync(path.join(root, 'app/src/__tests__/regression.test.ts'), 'test fixture');
    git('add', 'app/src/__tests__'); git('commit', '-qm', '仅补测试');
    assert.equal(releaseCadenceStatus(root).due, false);
    mkdirSync(path.join(root, 'app/scripts'), { recursive: true });
    writeFileSync(path.join(root, 'app/scripts/ide-conversation-smoke.mjs'), 'import assert from "node:assert/strict";');
    git('add', 'app/scripts/ide-conversation-smoke.mjs'); git('commit', '-qm', '仅补隔离IDE测试');
    assert.equal(releaseCadenceStatus(root).due, false);
    writeFileSync(path.join(root, 'app/scripts/runtime.mjs'), 'export const runtime = true;');
    git('add', 'app/scripts/runtime.mjs'); git('commit', '-qm', '运行核心仍须发布');
    assert.equal(releaseCadenceStatus(root).due, true);
    assert.deepEqual(releaseCadenceStatus(root).productionChanges, ['app/scripts/runtime.mjs']);
    state.lastDeployment.sha256 = 'invalid'; save();
    assert.throws(() => releaseCadenceStatus(root), /发布回执身份无效/);
    state.lastDeployment = null; state.baselineCommit = 'f'.repeat(40); save();
    assert.throws(() => releaseCadenceStatus(root), /不在main首父链|不在 main 首父链/);
    state.baselineCommit = baselineCommit; state.batchSize = 10; save();
    assert.throws(() => releaseCadenceStatus(root), /配置无效/);
    delete state.batchSize; save();
    git('checkout', '-q', '--detach');
    assert.throws(() => releaseCadenceStatus(root), /main/);
  } finally {
    assert.equal(path.dirname(root), path.resolve(parent));
    rmSync(root, { recursive: true, force: true });
  }
});
