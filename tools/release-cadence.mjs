import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const COMMIT_PATTERN = /^[a-f0-9]{40}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
// 兼容已有无.test后缀的隔离IDE验收入口；它不进入桌面/插件运行时，补断言不循环打包。
const LEGACY_TEST_ENTRYPOINTS = new Set(['app/scripts/ide-conversation-smoke.mjs']);

export function releaseCadenceStatus(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const state = JSON.parse(readFileSync(path.join(root, 'doc/reference/release-cadence.json'), 'utf8'));
  if (state.schemaVersion !== 2 || state.policy !== 'after-fix' || 'batchSize' in state || !COMMIT_PATTERN.test(state.baselineCommit)) {
    throw new Error('立即发布配置无效，禁止恢复十次门槛或猜测发布锚');
  }
  if (git('branch', '--show-current') !== 'main') {
    throw new Error('只允许在现有 main 检查发布计数');
  }
  const head = git('rev-parse', 'HEAD');
  const chain = git('rev-list', '--first-parent', head).split(/\r?\n/);
  const commitsSinceBaseline = chain.indexOf(state.baselineCommit);
  if (commitsSinceBaseline < 0) {
    throw new Error('发布计数锚不在 main 首父链，必须核查历史');
  }
  const receipt = state.lastDeployment;
  if (receipt !== null && (!receipt || receipt.sourceCommit !== state.baselineCommit
    || !SHA256_PATTERN.test(receipt.sha256) || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(receipt.version)
    || !Number.isFinite(Date.parse(receipt.deployedAt))
    || typeof receipt.receipt !== 'string' || !receipt.receipt.startsWith('doc/archive/'))) {
    throw new Error('发布回执身份无效，禁止移动计数锚');
  }
  const productionChanges = git('diff', '--name-only', state.baselineCommit, head, '--', 'app/').split(/\r?\n/)
    .filter(filename => filename && !filename.endsWith('.md') && !filename.includes('/__tests__/') && !LEGACY_TEST_ENTRYPOINTS.has(filename)
      && !/\.(?:test|browser)\.[^/]+$/.test(filename) && !/\/[^/]*fixture[^/]*$/.test(filename));
  return { head, baselineCommit: state.baselineCommit, commitsSinceBaseline,
    policy: state.policy, due: productionChanges.length > 0, productionChanges, lastDeployment: receipt };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (!['--check', '--report'].includes(process.argv[2]) || process.argv.length !== 3) {
      throw new Error('用法：node tools/release-cadence.mjs --check|--report');
    }
    const status = releaseCadenceStatus(fileURLToPath(new URL('../', import.meta.url)));
    console.log(JSON.stringify(status, null, 2));
    if (status.due && process.argv[2] === '--check') process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
