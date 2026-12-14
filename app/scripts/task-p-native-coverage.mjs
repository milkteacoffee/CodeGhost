import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUIRED_NATIVE_FILES = Object.freeze([
  'directory_snapshot.rs',
  'tool_identity.rs',
  'tool_identity/cache_state.rs',
  'read_lease.rs',
  'js_runtime/index_queries.rs',
]);

const MINIMUM = Object.freeze({ lines: 90, functions: 90, branches: 80 });
const normalized = path => path.replaceAll('\\', '/').replace(/\/$/, '').toLowerCase();

function metric(summary, name) {
  const value = summary?.[name];
  if (!value || !Number.isSafeInteger(value.count) || !Number.isSafeInteger(value.covered)
    || value.count < 0 || value.covered < 0 || value.covered > value.count) {
    throw new Error('覆盖率指标无效：' + name);
  }
  return { count: value.count, covered: value.covered, percent: value.count ? value.covered * 100 / value.count : null };
}

export function evaluateNativeCoverage(document, sourceRoot) {
  if (document?.type !== 'llvm.coverage.json.export' || !Array.isArray(document.data) || document.data.length !== 1
    || !Array.isArray(document.data[0]?.files)) throw new Error('必须提供完整的单对象 LLVM coverage JSON export');
  const files = document.data[0].files;
  const root = normalized(resolve(sourceRoot));
  const results = REQUIRED_NATIVE_FILES.map(relativePath => {
    const matches = files.filter(file => typeof file.filename === 'string'
      && normalized(file.filename) === root + '/' + relativePath.toLowerCase());
    if (matches.length !== 1) throw new Error('核心文件缺失或重复：' + relativePath);
    const file = matches[0];
    const metrics = Object.fromEntries(Object.keys(MINIMUM).map(name => [name, metric(file.summary, name)]));
    const reasons = [];
    for (const [name, minimum] of Object.entries(MINIMUM)) {
      if (!metrics[name].count) reasons.push(name + ' 分母为零，不能判定达标');
      else if (metrics[name].percent < minimum) reasons.push(name + ' 未达到 ' + minimum + '%');
    }
    if (!Array.isArray(file.branches) || file.branches.length === 0) {
      reasons.push('缺少原始分支边，region 或汇总百分比不能代替真实 branch');
    } else {
      const sourceBranches = new Map();
      for (const branch of file.branches) {
        if (!Array.isArray(branch) || branch.length !== 9
          || !branch.every(value => Number.isSafeInteger(value) && value >= 0)) {
          throw new Error('原始分支计数无效：' + relativePath);
        }
        const identity = branch.slice(0, 4).join(':') + ':' + branch.slice(6).join(':');
        const observed = sourceBranches.get(identity) ?? [false, false];
        observed[0] ||= branch[4] > 0;
        observed[1] ||= branch[5] > 0;
        sourceBranches.set(identity, observed);
      }
      const count = sourceBranches.size * 2;
      const covered = [...sourceBranches.values()].reduce((total, edges) => total + Number(edges[0]) + Number(edges[1]), 0);
      if (count !== metrics.branches.count || covered !== metrics.branches.covered) {
        reasons.push('原始 branch 边与汇总计数不一致');
      }
    }
    return { file: relativePath, metrics, passed: reasons.length === 0, reasons };
  });
  return {
    schemaVersion: 1,
    scope: '完整 P 原生目录、身份、共享缓存状态、租约和索引查询模块；不排除核心函数',
    minimum: MINIMUM,
    passed: results.every(result => result.passed),
    releaseAccepted: false,
    files: results,
  };
}

async function main(argumentsList) {
  if (argumentsList.length !== 3) throw new Error('用法：node scripts/task-p-native-coverage.mjs <llvm-export.json> <src-tauri/src> <report.json>');
  const [input, sourceRoot, output] = argumentsList;
  if (resolve(input).toLowerCase() === resolve(output).toLowerCase()) throw new Error('报告不得覆盖原始 LLVM export');
  const report = evaluateNativeCoverage(JSON.parse(await readFile(input, 'utf8')), sourceRoot);
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(report.files.map(file => file.file + ': ' + (file.passed ? 'passed' : 'failed')
    + ' ' + Object.entries(file.metrics).map(([name, value]) => name + '=' + (value.percent?.toFixed(2) ?? 'not_measured') + '%').join(', ')).join('\n'));
  if (!report.passed) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
