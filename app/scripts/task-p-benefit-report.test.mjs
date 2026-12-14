import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBenefitReport } from './task-p-benefit-report.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = (arm, extra = {}) => ({ arm, projectHash: 'a'.repeat(64), candidateSha256: 'b'.repeat(64),
  provider: 'approved-provider', model: 'approved-model', parameterHash: 'params', budgetHash: 'budget', promptsHash: 'prompts',
  currency: 'CNY', turns: 12, failedTurns: 0, evidence: 'isolated-evidence/run.json', toolExecutions: 30, identityProbes: 0,
  identityEnumerations: 0, dependencyCommands: 0, networkRequests: 12, inputTokens: 1000, outputTokens: 500, billedCost: null, elapsedMs: 4000, ...extra });
const input = extra => ({ version: 1, experiment: 'cache', evidenceKind: 'fixture', runs: [run('off'), run('reference'), run('execution', { toolExecutions: 3, identityProbes: 15 })], ...extra });

test('三臂分离执行、探针、Token与未知账单；fixture永不签真验收', () => {
  const result = buildBenefitReport(input());
  assert.equal(result.totals[2].identityProbes, 15); assert.equal(result.deltas[1].toolExecutions.reduction, 0.9);
  assert.equal(result.deltas[1].inputTokens.reduction, 0); assert.equal(result.deltas[1].billedCost, null);
  assert.equal(result.acceptance, 'not_run'); assert.equal(result.status, 'not_accepted'); assert.equal(result.releaseAccepted, false);
});

test('失败轮不丢弃、不计算可比收益', () => {
  const result = buildBenefitReport(input({ runs: [run('off'), run('reference'), run('execution', { failedTurns: 1 })] }));
  assert.equal(result.totals[2].failedTurns, 1); assert.equal(result.comparable, false); assert.equal(result.deltas[1].toolExecutions, null);
});

test('模型、候选、参数、输入、预算混用拒绝，不默认补零', () => {
  for (const field of ['provider', 'model', 'candidateSha256', 'parameterHash', 'budgetHash', 'promptsHash']) {
    assert.throws(() => buildBenefitReport(input({ runs: [run('off'), run('reference'), run('execution', { [field]: field === 'candidateSha256' ? 'c'.repeat(64) : 'different' })] })));
  }
  assert.throws(() => buildBenefitReport(input({ runs: [run('off', { inputTokens: undefined })] })), /未知值/);
});

test('真实数据只等待独立签收；经济路由允许模型不同但禁止任务身份不同', () => {
  const result = buildBenefitReport(input({ evidenceKind: 'real_provider' }));
  assert.equal(result.status, 'awaiting_independent_review'); assert.equal(result.acceptance, 'not_run');
  const economy = buildBenefitReport({ version: 1, experiment: 'readonly_economy', evidenceKind: 'fixture',
    runs: [run('fixed'), run('economy', { model: 'economy-model' })] });
  assert.equal(economy.comparable, true); assert.equal(economy.releaseAccepted, false);
});

test('公开报告CLI正常输出、参数错误、超限和损坏输入均有明确退出码', () => {
  const directory = mkdtempSync(join(tmpdir(), 'codeghost-p-benefit-'));
  const executable = fileURLToPath(new URL('./task-p-benefit-report.mjs', import.meta.url));
  const filename = join(directory, 'observations.json');
  const invoke = args => spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  try {
    writeFileSync(filename, JSON.stringify(input()));
    const valid = invoke([filename]); assert.equal(valid.status, 0); assert.equal(JSON.parse(valid.stdout).acceptance, 'not_run');
    assert.equal(invoke([]).status, 2);
    writeFileSync(filename, '{broken'); assert.equal(invoke([filename]).status, 2);
    writeFileSync(filename, 'x'.repeat(1048577)); assert.equal(invoke([filename]).status, 2);
  } finally {
    assert.ok(directory.startsWith(join(tmpdir(), 'codeghost-p-benefit-'))); rmSync(directory, { recursive: true, force: true });
  }
});

test('报告边界拒绝无效实验、缺失身份、非法轮数与小数计数', () => {
  for (const invalid of [null, {}, { ...input(), version: 2 }, { ...input(), experiment: 'other' },
    { ...input(), evidenceKind: 'unverified' }, { ...input(), runs: [] }, { ...input(), runs: Array(301).fill(run('off')) }]) {
    assert.throws(() => buildBenefitReport(invalid));
  }
  for (const extra of [{ arm: 'other' }, { turns: 0 }, { failedTurns: 13 }, { failedTurns: -1 },
    { evidence: '' }, { projectHash: 'invalid' }, { toolExecutions: 1.5 }, { billedCost: -1 }]) {
    assert.throws(() => buildBenefitReport(input({ runs: [run('off', extra)] })));
  }
  const negative = buildBenefitReport(input({ runs: [run('off'), run('reference'), run('execution', { toolExecutions: 40 })] }));
  assert.ok(negative.deltas[1].toolExecutions.reduction < 0);
});
