import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const binary = resolve(process.argv[2] ?? 'app/src-tauri/target/debug/codeghost.exe');
const help = spawnSync(binary, ['run', '--help'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
assert.ifError(help.error);
assert.ok(help.status === 0 && help.stdout.includes('codeghost usage'), '被测 EXE 尚未包含 usage 子命令，请先重新构建 native-cli-runtime');
const root = await mkdtemp(join(tmpdir(), 'codeghost-native-usage-'));
const data = join(root, 'com.codeghost.dev', 'persistent-kv');
await mkdir(data, { recursive: true });
const file = join(data, 'codeghost__usage-ledger__v1.json');
const today = new Date();
const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
const ledger = { entries: [{ day, purpose: 'review', providerId: 'private-provider', model: '\u001b[31mprivate-model', requests: 3, failures: 1, cancelledRequests: 0, inputTokens: 100, outputTokens: 20, cost: 0.012, unpricedRequests: 1, estimatedRequests: 1, sessionIds: ['private-session'] }], expiredRequests: 2, omittedRequests: 4 };
await writeFile(file, JSON.stringify(ledger));
const env = { ...process.env, LOCALAPPDATA: root, CODEGHOST_HOME: root, PATH: '', CODEGHOST_NODE: join(root, 'missing-node.exe') };
const checks = [];
function run(args) {
  const result = spawnSync(binary, args, { env, cwd: root, encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.ifError(result.error);
  return result;
}
for (const by of ['purpose', 'model', 'session']) {
  for (const format of ['json', 'csv', 'table']) {
    const result = run(['usage', '--days', '7', '--by', by, '--format', format]);
    assert.equal(result.status, 0, `${by}/${format}: ${result.stderr} ${result.stdout}`);
    assert.ok(!/private-|\u001b/.test(result.stdout), '输出应匿名且不含控制字符');
    assert.ok(result.stdout.trim());
    if (format === 'json') {
      const report = JSON.parse(result.stdout);
      assert.equal(report.total.requests, 3);
      assert.equal(report.total.cost, 0.012);
      assert.equal(report.total.unpricedRequests, 1);
      assert.equal(report.total.estimatedRequests, 1);
    }
    checks.push({ name: `${by}/${format}`, passed: true });
  }
}
for (const args of [['usage', '--days', '61'], ['usage', '--by', 'bad'], ['usage', '--format', 'bad'], ['usage', '--days', '7', '--days', '8']]) {
  assert.equal(run(args).status, 2);
  checks.push({ name: `拒绝参数 ${args.slice(1).join(' ')}`, passed: true });
}
assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), ledger, '只读查询不得修改台账');
await writeFile(file, '{bad-ledger');
const corrupt = run(['usage', '--format', 'json']);
assert.notEqual(corrupt.status, 0, '损坏台账不能冒充零请求成功');
assert.equal(await readFile(file, 'utf8'), '{bad-ledger');
checks.push({ name: '损坏台账拒绝且保留原文', passed: true });
const report = { status: 'passed', binary, sha256: createHash('sha256').update(await readFile(binary)).digest('hex'), root, checks, boundary: '实际本机调试 EXE、隔离 KV、空 PATH/缺 Node；不是干净跨机、真实供应商账单或桌面操作验收。此命令设计只读统计，不主动发网络请求，未做网络层监控。' };
await writeFile(join(root, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
