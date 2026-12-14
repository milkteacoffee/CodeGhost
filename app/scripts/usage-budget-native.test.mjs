import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

assert.ok(process.argv[2], '必须显式提供本次隔离候选EXE，不使用默认release路径');
const binary = resolve(process.argv[2]);
const expectStale = process.argv[3] === '--expect-stale';
const fixture = await mkdtemp(join(tmpdir(), 'codeghost-budget-process-'));
const data = join(fixture, 'com.codeghost.app', 'persistent-kv');
const firstWorkspace = join(fixture, 'first-project');
const secondWorkspace = join(fixture, 'second-project');
for (const directory of [data, firstWorkspace, secondWorkspace]) await mkdir(directory, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(key)) delete env[key];
}
Object.assign(env, { PATH: '', LOCALAPPDATA: fixture, APPDATA: join(fixture, 'roaming'), USERPROFILE: fixture, HOME: fixture,
  CODEGHOST_HOME: fixture, CODEGHOST_NODE: join(fixture, 'missing-node.exe'), CODEGHOST_API_KEY_QWEN: 'fixture-only-not-a-secret' });
const children = new Set();
const launch = (label, workspace) => {
  const child = spawn(binary, ['run', '-p', label + ' 只回复已收到，不写文件、不执行工具。', '-o', 'stream-json', '--max-rounds', '2'],
    { cwd: workspace, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  return new Promise((resolveRun, reject) => {
    child.once('error', reject);
    child.once('close', code => { children.delete(child); resolveRun({ code, stdout, stderr }); });
  });
};
const counts = { first: 0, second: 0 };
let secondResult;
let observedCost;
let serverError;
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer fixture-only-not-a-secret');
    let raw = '';
    for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 2_000_000); }
    const body = JSON.parse(raw);
    const first = JSON.stringify(body.messages).includes('BUDGET_FIRST_INSTANCE');
    const label = first ? 'first' : 'second';
    counts[label] += 1;
    assert.ok(counts.first <= 2 && counts.second <= 1, '不得意外多次付费请求');
    if (first && counts.first === 1) {
      secondResult = await launch('BUDGET_SECOND_INSTANCE', secondWorkspace);
      assert.equal(secondResult.code, 0, secondResult.stdout + secondResult.stderr);
      const ledger = JSON.parse(await readFile(join(data, 'codeghost__usage-ledger__v1.json'), 'utf8'));
      observedCost = ledger.entries.reduce((sum, row) => sum + row.cost, 0);
      assert.ok(observedCost >= 2, '第二个真实EXE必须实际落盘达到预算的用量');
      await save('codeghost.usage-budget.v1', { daily: 1 });
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'fixture retry after other process settlement' } }));
    } else {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: '已收到。' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: first ? 1 : 1_000_000, completion_tokens: 1 } }) + '\n\ndata: [DONE]\n\n');
    }
  } catch (error) {
    serverError ??= error;
    if (!response.headersSent) response.writeHead(500);
    response.end('{"error":{"message":"budget fixture failed"}}');
  }
});
await new Promise(resolveServer => server.listen(0, '127.0.0.1', resolveServer));
const save = (key, value) => writeFile(join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
const timer = setTimeout(() => { for (const child of children) child.kill(); server.closeAllConnections(); }, 45_000);
try {
  await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen-plus' });
  await save('codeghost.provider-config.v1', { providers: { qwen: { baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    protocol: 'openai', models: ['qwen-plus'], pricing: { 'qwen-plus': { inputPerMillion: 2, outputPerMillion: 0, currency: 'CNY' } } } } });
  await save('codeghost.model-routing.v1', { strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
  await save('codeghost.usage-budget.v1', { daily: 10 });
  const firstResult = await launch('BUDGET_FIRST_INSTANCE', firstWorkspace);
  await writeFile(join(fixture, 'first.ndjson'), firstResult.stdout);
  await writeFile(join(fixture, 'first.stderr.log'), firstResult.stderr);
  if (secondResult) {
    await writeFile(join(fixture, 'second.ndjson'), secondResult.stdout);
    await writeFile(join(fixture, 'second.stderr.log'), secondResult.stderr);
  }
  if (serverError) throw serverError;
  assert.equal(counts.second, 1);
  if (expectStale) {
    assert.equal(counts.first, 2, '旧基线应复现已落盘费用后仍多发一次请求');
  } else {
    assert.equal(counts.first, 1, '新实例必须在重试网络前刷新已落盘用量');
    assert.notEqual(firstResult.code, 0, '预算阻断不能宣称任务成功');
    assert.match(firstResult.stdout + firstResult.stderr, /日预算已达上限/);
  }
  const report = { status: 'passed', binary, fixture, expectStale, counts, observedCost,
    firstExit: firstResult.code, secondExit: secondResult.code,
    scope: '本机两个真实EXE、共享原生KV、不同隔离项目、空PATH/缺Node；HTTP和Token用量合成。第二EXE真实落盘费用后，夹具直接将预算从10收紧至1，模拟另一界面保存。证明请求前刷新已落盘预算/成本，不证明真实GUI保存、同时在途硬封顶、真实账单或跨机验收。' };
  await writeFile(join(fixture, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(timer);
  for (const child of children) child.kill();
  server.closeAllConnections();
  await new Promise(resolveServer => server.close(resolveServer));
}
