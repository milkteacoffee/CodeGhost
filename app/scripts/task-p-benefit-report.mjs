import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const metrics = ['toolExecutions', 'identityProbes', 'identityEnumerations', 'dependencyCommands', 'networkRequests',
  'inputTokens', 'outputTokens', 'billedCost', 'elapsedMs'];
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const text = value => typeof value === 'string' && value.trim() && value.length <= 512 && !/[\r\n\0]/.test(value);

export function buildBenefitReport(input) {
  if (!input || input.version !== 1 || !['cache', 'readonly_economy'].includes(input.experiment)
    || !['fixture', 'real_provider'].includes(input.evidenceKind) || !Array.isArray(input.runs) || !input.runs.length || input.runs.length > 300) {
    throw Error('需要 version=1、实验种类、证据种类以及1～300份原始运行记录');
  }
  const arms = input.experiment === 'cache' ? ['off', 'reference', 'execution'] : ['fixed', 'economy'];
  const identityFields = ['projectHash', 'candidateSha256', 'parameterHash', 'budgetHash', 'promptsHash', 'currency'];
  if (input.experiment === 'cache') identityFields.push('provider', 'model');
  let baselineIdentity;
  const rows = new Map(arms.map(arm => [arm, []]));
  for (const run of input.runs) {
    if (!rows.has(run.arm) || !Number.isSafeInteger(run.turns) || run.turns < 1 || !Number.isSafeInteger(run.failedTurns)
      || run.failedTurns < 0 || run.failedTurns > run.turns || !text(run.evidence) || !text(run.provider) || !text(run.model)
      || identityFields.some(field => !text(run[field]))) throw Error('运行身份、模型、证据路径、轮次或失败计数无效');
    if (!/^[a-f0-9]{64}$/i.test(run.projectHash) || !/^[a-f0-9]{64}$/i.test(run.candidateSha256)) throw Error('项目与候选必须有 SHA-256');
    const current = JSON.stringify(identityFields.map(field => run[field]));
    if (baselineIdentity && current !== baselineIdentity) throw Error('对照身份不同：项目、候选、输入、参数或预算不一致');
    baselineIdentity = current;
    for (const metric of metrics) if (run[metric] !== null && !nonnegative(run[metric])) throw Error('指标必须非负；未知值显式填 null，不能填0冒充已测');
    if (metrics.filter(metric => !['billedCost', 'elapsedMs'].includes(metric)).some(metric => run[metric] !== null && !Number.isSafeInteger(run[metric]))) {
      throw Error('执行、请求和 Token 计数必须为整数');
    }
    rows.get(run.arm).push(run);
  }
  const totals = arms.map(arm => {
    const runs = rows.get(arm);
    return { arm, runs: runs.length, turns: runs.reduce((sum, run) => sum + run.turns, 0),
      failedTurns: runs.reduce((sum, run) => sum + run.failedTurns, 0),
      ...Object.fromEntries(metrics.map(metric => [metric, runs.length && runs.every(run => run[metric] !== null)
        ? runs.reduce((sum, run) => sum + run[metric], 0) : null])),
      routes: [...new Set(runs.map(run => run.provider + '/' + run.model))] };
  });
  const comparable = totals.every(row => row.runs === totals[0].runs && row.runs > 0 && row.turns === totals[0].turns && row.turns > 10 && row.failedTurns === 0);
  const deltas = totals.slice(1).map(row => ({ arm: row.arm, baseline: totals[0].arm,
    ...Object.fromEntries(metrics.map(metric => [metric, comparable && row[metric] !== null && totals[0][metric] !== null && totals[0][metric] > 0
      ? { baseline: totals[0][metric], observed: row[metric], reduction: (totals[0][metric] - row[metric]) / totals[0][metric] } : null])) }));
  return { version: 1, experiment: input.experiment, evidenceKind: input.evidenceKind,
    status: input.evidenceKind === 'real_provider' && comparable ? 'awaiting_independent_review' : 'not_accepted',
    releaseAccepted: false, acceptance: 'not_run', comparable, totals, deltas,
    note: '只整理原始观测，不签收真实性、质量或发布。失败轮保留；任何未知指标不推算。指纹探针、原工具执行、请求、Token、账单与延迟分别比较；字符减少不是 Token 或费用节省。经济模型须另做同质量盲评与升级边界复核。' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw Error('用法：node scripts/task-p-benefit-report.mjs <测试人员填写的JSON>');
    const bytes = readFileSync(process.argv[2]);
    if (bytes.length > 1048576) throw Error('输入不得超过1MiB');
    process.stdout.write(JSON.stringify(buildBenefitReport(JSON.parse(bytes.toString('utf8'))), null, 2) + '\n');
  } catch (error) { process.stderr.write(String(error.message) + '\n'); process.exitCode = 2; }
}
