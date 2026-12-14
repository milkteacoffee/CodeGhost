import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { languageCaseReady, languageToolchainCases } from './language-toolchain-cases.mjs';
import { languageAttemptPassed, runToolchainStage, toolchainEnvironment, verifyLanguageToolchains } from './verify-language-toolchains.mjs';

const tools = { python: 'python', java: 'java', javac: 'javac', dotnet: 'dotnet', cpp: 'cl', go: 'go', node: 'node', vuePackages: '/explicit/vue' };
test('六语言无遗漏且每项包含真实测试与错误/修复实现', () => {
  const cases = languageToolchainCases(tools);
  assert.deepEqual(cases.map(entry => entry.language).sort(), ['cpp', 'csharp', 'go', 'java', 'python', 'vue']);
  for (const entry of cases) {
    assert.ok(languageCaseReady(entry, tools).ready);
    assert.equal(entry.stages.at(-1).test, true);
    assert.notEqual(entry.implementation('-'), entry.implementation('+'));
  }
});
test('缺工具不得空跑成功或安装', () => {
  for (const entry of languageToolchainCases({})) assert.equal(languageCaseReady(entry, {}).ready, false);
});
test('构建失败、超时、空集合及普通进程失败不得冒充测试失败', () => {
  const entry = languageToolchainCases(tools).find(entry => entry.language === 'java');
  const stages = [{ exitCode: 0, stdout: '', stderr: '' }, { exitCode: 1, stdout: '', stderr: 'AssertionError: inventory assertion' }];
  const success = [{ exitCode: 0, stdout: '', stderr: '' }, { exitCode: 0, stdout: '', stderr: '' }];
  assert.equal(languageAttemptPassed(entry, [{ stages }, { stages: success }]), true);
  assert.equal(languageAttemptPassed(entry, []), false);
  assert.equal(languageAttemptPassed(entry, [{ stages: [stages[0]] }, { stages: success }]), false);
  for (const stage of [{ ...stages[1], timedOut: true }, { ...stages[1], overflow: true }, { ...stages[1], error: 'spawn error' }, { ...stages[1], stderr: 'compiler failed' }, { ...stages[1], exitCode: null }]) {
    assert.equal(languageAttemptPassed(entry, [{ stages: [stages[0], stage] }, { stages: success }]), false);
  }
});
test('子进程环境不继承密钥代理或用户缓存，不自动下载Go或NuGet', () => {
  const env = toolchainEnvironment(tools, '/isolated', 'go');
  assert.equal(env.GOPROXY, 'off'); assert.equal(env.GOTOOLCHAIN, 'local'); assert.equal(env.GOENV, 'off');
  assert.equal(env.PYTHONNOUSERSITE, '1'); assert.equal(env.DOTNET_CLI_TELEMETRY_OPTOUT, '1');
  assert.ok(env.ProgramFiles.startsWith(join('/isolated', 'machine')));
  assert.ok(env['ProgramFiles(x86)'].startsWith(join('/isolated', 'machine')));
  assert.equal(Object.keys(env).some(key => /API_KEY|TOKEN|AUTH|SECRET|HTTP_PROXY|NODE_OPTIONS/.test(key)), false);
});
test('报告留存六语言与失败，不把环境夹具当完整任务O', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'codeghost-language-report-'));
  try {
    const evidence = join(parent, 'first');
    const report = await verifyLanguageToolchains({ tools: {}, evidence, run: async () => { throw Error('缺工具不得启动'); } });
    assert.equal(report.passed, false); assert.equal(report.taskOAccepted, false); assert.equal(report.results.length, 6);
    assert.equal(report.results.every(entry => entry.status === 'blocked'), true);
    assert.equal(JSON.parse(await readFile(join(evidence, 'report.json'), 'utf8')).realProvider, 'not_run');
    await assert.rejects(verifyLanguageToolchains({ tools: {}, evidence }), /EEXIST/);
  } finally {
    assert.equal(dirname(resolve(parent)), resolve(tmpdir()));
    await rm(parent, { recursive: true, force: true });
  }
});
test('真实子进程到期必须失败并结束，不将取消当通过', async () => {
  const result = await runToolchainStage({ program: process.execPath, args: ['-e', 'setTimeout(() => {}, 10000)'] }, process.cwd(), toolchainEnvironment({ node: process.execPath }, tmpdir(), 'node'), 150);
  assert.equal(result.timedOut, true); assert.notEqual(result.exitCode, 0);
});
