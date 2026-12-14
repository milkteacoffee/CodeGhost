import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const TIMEOUT_MS = 60_000;
const MAX_BUCKETS = 4096;
const KEY = 'fixture-only-not-a-secret';
assert.ok(process.argv[2] && process.argv[3], 'Explicit candidate EXE and unique report required');
const binary = resolve(process.argv[2]);
const reportPath = resolve(process.argv[3]);
const legacyControl = process.argv[4] === '--legacy-loss-control';
assert.ok(binary.toLowerCase().includes('.dgb-local'), 'Never run legacy release/CodeGhost.exe');
const fixture = await mkdtemp(join(dirname(reportPath), 'native-budget-retention-'));
const workspace = join(fixture, 'project');
const data = join(fixture, 'com.codeghost.app', 'persistent-kv');
await mkdir(workspace);
await mkdir(data, { recursive: true });
const file = key => join(data, key.replaceAll('.', '__') + '.json');
const save = (key, value) => writeFile(file(key), JSON.stringify(value));
const ledgerKey = 'codeghost.usage-ledger.v1';
const budgetKey = 'codeghost.usage-budget.v1';
let requests = 0;
let serverError;
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, `Bearer ${KEY}`);
    let raw = '';
    for await (const chunk of request) {
      raw += chunk;
      assert.ok(raw.length < 2_000_000);
    }
    JSON.parse(raw);
    requests += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'budget-retention-ok' },
      finish_reason: 'stop' }], usage: { prompt_tokens: 250_000, completion_tokens: 1 } })
      + '\n\ndata: [DONE]\n\n');
  } catch (error) {
    serverError = error;
    response.writeHead(500);
    response.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const environment = { ...process.env };
for (const name of Object.keys(environment)) {
  if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(name)) {
    delete environment[name];
  }
}
Object.assign(environment, { PATH: '', LOCALAPPDATA: fixture, APPDATA: join(fixture, 'roaming'),
  USERPROFILE: fixture, HOME: fixture, CODEGHOST_HOME: fixture,
  CODEGHOST_NODE: join(fixture, 'absent-node.exe'), CODEGHOST_API_KEY_QWEN: KEY });
const attempts = [];
async function run(label, budget) {
  await save(budgetKey, budget);
  const before = requests;
  const child = spawn(binary, ['run', '-p', '只回答 budget-retention-ok', '-o', 'stream-json',
    '--max-rounds', '1'], { cwd: workspace, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  let expired = false;
  const timer = setTimeout(() => { expired = true; child.kill(); }, TIMEOUT_MS);
  let code;
  try {
    code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  } finally { clearTimeout(timer); }
  const attempt = { label, budget, code, requests: requests - before, stdout, stderr, expired };
  attempts.push(attempt);
  await writeFile(join(fixture, label + '.json'), JSON.stringify(attempt, null, 2));
  assert.equal(expired, false);
  if (serverError) { throw serverError; }
  return attempt;
}
function blocked(attempt, pattern) {
  assert.notEqual(attempt.code, 0, attempt.stdout + attempt.stderr);
  assert.match(attempt.stdout + attempt.stderr, pattern);
  assert.equal(attempt.requests, 0);
}
async function verify() {
  await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen-plus' });
  await save('codeghost.provider-config.v1', { providers: { qwen: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, protocol: 'openai', models: ['qwen-plus'],
    pricing: { 'qwen-plus': { inputPerMillion: 1, outputPerMillion: 0 } },
  } } });
  const now = new Date();
  const day = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-');
  const entries = Array.from({ length: MAX_BUCKETS }, (_, index) => ({ day, purpose: 'development',
    providerId: 'fixture', model: `fixture-${index}`, sessionIds: [], requests: 1, failures: 0,
    cancelledRequests: 0, inputTokens: 0, outputTokens: 0, cost: index === MAX_BUCKETS - 1 ? 2 : 0,
    unpricedRequests: 0, estimatedRequests: 0 }));
  await save(ledgerKey, { entries, omittedRequests: 0, expiredRequests: 0 });
  const first = await run('actual-eviction', {});
  assert.equal(first.code, 0, first.stdout + first.stderr);
  assert.equal(first.requests, 1);
  const stored = JSON.parse(await readFile(file(ledgerKey), 'utf8'));
  assert.equal(stored.entries.length, MAX_BUCKETS);
  assert.equal(stored.omittedRequests, 1);
  await writeFile(join(fixture, 'ledger-after-eviction.json'), JSON.stringify(stored, null, 2));
  const daily = await run('daily-after-independent-restart', { daily: 2 });
  if (legacyControl) {
    assert.equal(stored.budgetCarry, undefined);
    assert.equal(daily.code, 0);
    assert.equal(daily.requests, 1, 'Known old EXE wrongly sends after losing the two-yuan bucket');
    return { status: 'legacy-loss-reproduced', lostCost: 2, unintendedRequests: 1 };
  }
  assert.equal(stored.budgetCarry.days[0].cost, 2);
  assert.equal(stored.budgetCarry.unknownRequests, 0);
  blocked(daily, /预算已达上限/);
  blocked(await run('monthly-after-independent-restart', { monthly: 2 }), /预算已达上限/);
  const raised = await run('raised-positive-control', { daily: 3, monthly: 3 });
  assert.equal(raised.code, 0);
  assert.equal(raised.requests, 1);
  const unknown = { entries: [], omittedRequests: 7, expiredRequests: 0 };
  await save(ledgerKey, unknown);
  blocked(await run('legacy-unknown', { daily: 10 }), /历史用量明细已淘汰/);
  assert.deepEqual(JSON.parse(await readFile(file(ledgerKey), 'utf8')), unknown);
  blocked(await run('zero-limit-with-unknown', { daily: 0 }), /预算已达上限/);
  const unlimited = await run('explicit-no-limit-positive-control', {});
  assert.equal(unlimited.code, 0);
  assert.equal(unlimited.requests, 1);
  blocked(await run('unknown-survives-new-accounting', { daily: 10 }), /历史用量明细已淘汰/);
  const retained = JSON.parse(await readFile(file(ledgerKey), 'utf8'));
  assert.equal(retained.budgetCarry.unknownRequests, 7);
  return { status: 'passed', preservedCost: 2, blockedAttempts: 5, positiveControlRequests: 3 };
}
try {
  const results = await verify();
  const report = { ...results, binary, sha256: createHash('sha256').update(await readFile(binary)).digest('hex'),
    fixture, attempts, scope: 'Actual independent EXE processes and native KV files; empty PATH, absent external Node. HTTP/SSE and pricing are synthetic. Not GUI, real Provider, real bill, in-flight reservation or cross-machine acceptance.' };
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, attempts: attempts.map(({ label, code, requests }) => ({ label, code, requests })) }, null, 2));
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
