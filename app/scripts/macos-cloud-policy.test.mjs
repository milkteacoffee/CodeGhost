import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { checkMacosCloudRequest, validateMacosCloudRequest } from './macos-cloud-policy.mjs';
import { macosArtifactManifest } from './package-macos-preview.mjs';

const commit = 'a'.repeat(40);
const request = (architecture = 'arm64') => ({ repository: { private: true }, ref: 'refs/heads/main',
  inputs: { architecture, source_commit: commit, budget_confirmed: 'true' } });

test('只接受私有main、明确预算和精确源码的双架构原生云构建', () => {
  for (const architecture of ['arm64', 'x64']) {
    for (const budget_confirmed of [true, 'true']) {
      const event = request(architecture); event.inputs.budget_confirmed = budget_confirmed;
      assert.deepEqual(validateMacosCloudRequest(event, commit, 'main', architecture),
        { commit, architecture, privateRepository: true, deployment: 'manual_verified_preview_only' });
    }
  }
});

test('公开仓库、未授权预算、错分支、错提交与错架构全部拒绝', () => {
  for (const event of [undefined, {}, { ...request(), repository: { private: false } }, { ...request(), repository: {} }]) {
    assert.throws(() => validateMacosCloudRequest(event, commit, 'main', 'arm64'), /私有仓库/);
  }
  assert.throws(() => validateMacosCloudRequest(request(), commit, 'topic', 'arm64'), /main分支/);
  assert.throws(() => validateMacosCloudRequest({ ...request(), ref: 'refs/tags/main' }, commit, 'main', 'arm64'), /main分支/);
  for (const budget_confirmed of [false, 'false', undefined, 1]) {
    const event = request(); event.inputs.budget_confirmed = budget_confirmed;
    assert.throws(() => validateMacosCloudRequest(event, commit, 'main', 'arm64'), /额度与费用/);
  }
  for (const source_commit of ['a'.repeat(39), 'b'.repeat(40), '', 'main']) {
    const event = request(); event.inputs.source_commit = source_commit;
    assert.throws(() => validateMacosCloudRequest(event, commit, 'main', 'arm64'), /完整源码/);
  }
  assert.throws(() => validateMacosCloudRequest(request(), 'main', 'main', 'arm64'), /完整源码/);
  for (const architecture of ['x64', 'ia32', undefined]) {
    assert.throws(() => validateMacosCloudRequest(request(), commit, 'main', architecture), /架构/);
  }
});

test('本机与缺少事件的环境不能冒充已授权云构建', async () => {
  await assert.rejects(checkMacosCloudRequest('.', {}), /已授权/);
  await assert.rejects(checkMacosCloudRequest('.', { GITHUB_ACTIONS: 'true' }), /已授权/);
});

const candidate = { buildProfile: 'release', debugAssertions: false, status: 'developer_preview_only', version: '0.0.1.1', sourceCommit: commit, sourceSha256: 'C'.repeat(64),
  target: 'aarch64-apple-darwin', architecture: 'arm64', limitations: ['合成测试，不是真实Mac产物'] };
const files = () => ['zip', 'dmg'].map(kind => ({ kind, name: `CodeGhost-preview.${kind}`, bytes: 123, sha256: 'd'.repeat(64) }));
test('分发清单保留未签名、未公证与未验收事实，不冒称已经官网发布', () => {
  const manifest = macosArtifactManifest(candidate, files());
  assert.equal(manifest.platform, 'macos'); assert.equal(manifest.channel, 'preview');
  assert.equal(manifest.sourceCommit, commit); assert.equal(manifest.signed, false);
  assert.equal(manifest.buildProfile, 'release'); assert.equal(manifest.debugAssertions, false); assert.equal(manifest.sourceMaps, false);
  assert.equal(manifest.notarized, false); assert.equal(manifest.nativeAcceptance, 'not_run');
  assert.equal(manifest.publicDeployment, false); assert.equal(manifest.runtime, 'system-node-npm-required');
});

test('错误来源、架构、空文件、伪散列、路径穿越与缺失分发格式全部失败关闭', () => {
  for (const patch of [{ buildProfile: 'debug' }, { debugAssertions: true }, { status: 'published' }, { version: 'latest' }, { sourceCommit: 'main' }, { sourceSha256: 'no' }, { target: 'windows-x64' }]) {
    assert.throws(() => macosArtifactManifest({ ...candidate, ...patch }, files()), /来源或架构/);
  }
  for (const list of [null, [], files().slice(0, 1), [files()[0], files()[0]]]) {
    assert.throws(() => macosArtifactManifest(candidate, list), /文件清单/);
  }
  for (const patch of [{ kind: 'exe' }, { name: '../CodeGhost.zip' }, { name: 'CodeGhost.exe' }, { bytes: 0 }, { bytes: 1.2 }, { sha256: 'bad' }]) {
    const list = files(); list[0] = { ...list[0], ...patch };
    assert.throws(() => macosArtifactManifest(candidate, list), /文件清单/);
  }
});

test('原生构建合同模块在测试库中只声明一次', async () => {
  const source = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.equal([...source.matchAll(/^mod runtime_build;$/gm)].length, 1);
});

test('原生测试上下文启用测试模式，不重复嵌入Mac应用信息段', async () => {
  for (const filename of ['verification_ipc_tests.rs', 'desktop_icon_tests.rs']) {
    const source = await readFile(new URL('../src-tauri/src/' + filename, import.meta.url), 'utf8');
    assert.match(source, /tauri::generate_context!\(test = true\)/);
    assert.doesNotMatch(source, /tauri::generate_context!\(\)/);
  }
});

test('云流程只手动触发，动作固定提交，不携带生产凭据和自动部署', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/macos-preview.yml', import.meta.url), 'utf8');
  assert.match(workflow, /workflow_dispatch:/); assert.doesNotMatch(workflow, /(?:^|\n)  (?:push|pull_request|schedule):/);
  assert.match(workflow, /contents: read/); assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /github.event.repository.private/); assert.ok(workflow.includes("timeout-minutes: ${{ inputs.architecture == 'arm64' && 24 || 39 }}"));
  for (const action of workflow.matchAll(/uses: ([^\n]+)/g)) assert.match(action[1], /^actions\/[a-z-]+@[a-f0-9]{40}$/);
  assert.doesNotMatch(workflow, /secrets\.|ssh|scp|47\.238/);
  assert.ok(workflow.includes('node scripts/macos-cloud-policy.mjs'));
  assert.match(workflow, /macos-15-intel/);
});
