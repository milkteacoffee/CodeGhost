import assert from 'node:assert/strict';
import { readFixtureSessions } from './native-fixture-history.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

assert.ok(process.argv[2] && process.argv[3], '必须显式指定候选EXE和本批报告路径');
const binary = resolve(process.argv[2]);
const reportPath = resolve(process.argv[3]);
assert.ok(binary.toLowerCase().includes('.dgb-local'), '不读取或运行历史release包');
const singleHint = '[y 允许 / n 拒绝] > ';
const allHint = '[y 允许 / n 拒绝 / a 本轮全部允许] > ';
const scenarios = [
  { name: 'zero-reject', task: 0, actions: [['n', 0]], requests: 0 },
  { name: 'zero-a-invalid', task: 0, actions: [['a', 0], ['y', 0], ['y', 1], ['n', 2]], requests: 2, rounds: 3 },
  { name: 'zero-three-requests', task: 0, actions: [['y', 0], ['y', 1], ['y', 2]], requests: 3, rounds: 3 },
  { name: 'positive-resume', task: 1, actions: [['y', 1]], requests: 2, rounds: 2 },
  { name: 'read-only-budget', task: 0, actions: [['y', 0], ['y', 1]], requests: 2, rounds: 2, forbiddenWrite: true },
  { name: 'compact-approve', task: 0, actions: [['y', 0]], requests: 1, compact: true },
  { name: 'compact-reject', task: 0, actions: [['n', 0]], requests: 0, compact: true },
  { name: 'daily-tightened', task: 0, actions: [['y', 0]], requests: 0, tightenDaily: true },
  { name: 'ordinary-tool-all', actions: [['a', 1]], requests: 2, rounds: 2, ordinary: true },
];
const attempts = [];
const kvPath = (state, key) => join(state.data, key.replaceAll('.', '__') + '.json');
const save = (state, key, value) => writeFile(kvPath(state, key), JSON.stringify(value));

function cleanEnvironment(fixture) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(key)) delete env[key];
  }
  return { ...env, PATH: '', LOCALAPPDATA: fixture, APPDATA: join(fixture, 'roaming'), USERPROFILE: fixture,
    HOME: fixture, CODEGHOST_HOME: fixture, CODEGHOST_NODE: join(fixture, 'absent-node.exe'),
    CODEGHOST_API_KEY_QWEN: 'fixture-only-not-a-secret' };
}

function responseDelta(scenario, count) {
  if (count >= (scenario.rounds ?? 1)) return { content: '合成预算交互结束；未运行项目验证。' };
  const names = scenario.ordinary ? ['first.txt', 'second.txt'] : ['fixture.txt'];
  const tool = scenario.ordinary || scenario.forbiddenWrite ? 'write_file' : 'read_file';
  return { tool_calls: names.map((name, index) => ({ index, id: 'fixture-' + count + '-' + index, type: 'function',
    function: { name: tool, arguments: JSON.stringify({ path: scenario.forbiddenWrite ? 'forbidden.txt' : name,
      ...(scenario.forbiddenWrite ? { content: '禁止写入' } : scenario.ordinary ? { content: 'approved-' + name } : {}) }) } })) };
}

async function startServer(state, scenario) {
  state.server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers.authorization, 'Bearer fixture-only-not-a-secret');
      let raw = '';
      for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 2_000_000); }
      state.requestBodies.push(JSON.parse(raw)); state.requests++;
      assert.ok(state.requests <= scenario.requests, '未获许可的网络请求或意外重放');
      const delta = responseDelta(scenario, state.requests);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 1000, completion_tokens: 1 } }) + '\n\ndata: [DONE]\n\n');
    } catch (error) {
      state.failure ??= error;
      response.writeHead(500); response.end(); state.child?.kill();
    }
  });
  await new Promise(resolve => state.server.listen(0, '127.0.0.1', resolve));
}

function inputHandler(state, scenario) {
  const hint = scenario.ordinary ? allHint : singleHint;
  const count = () => state.stdout.split(hint).length - 1;
  const update = () => {
    if (state.busy) return;
    state.busy = true;
    void (async () => {
      while (state.seen < count()) {
        assert.ok(state.seen < scenario.actions.length, '出现未声明的额外审批');
        const [answer, expectedRequests] = scenario.actions[state.seen];
        assert.equal(state.requests, expectedRequests, '确认前实际请求数不符');
        state.prompts.push({ number: state.seen + 1, answer, requestsBeforeAnswer: state.requests }); state.seen++;
        if (scenario.tightenDaily) await save(state, 'codeghost.usage-budget.v1', { task: 0, daily: 0 });
        state.child.stdin.write(answer + '\n');
      }
      if ((state.stdout.match(/\n> /g)?.length ?? 0) >= 2 && !state.exitSent) {
        assert.equal(state.seen, scenario.actions.length, '任务提前返回，未完成预期确认');
        state.exitSent = true; state.child.stdin.end('/exit\n');
      }
    })().catch(error => { state.failure ??= error; state.child.kill(); }).finally(() => {
      state.busy = false;
      if (!state.failure && state.seen < count()) update();
    });
  };
  return update;
}

async function seedFixture(state, scenario) {
  await save(state, 'codeghost.prefs.v1', { providerId: 'qwen', model: 'budget-fixture' });
  await save(state, 'codeghost.provider-config.v1', { providers: { qwen: {
    baseUrl: 'http://127.0.0.1:' + state.server.address().port + '/v1', protocol: 'openai', models: ['budget-fixture'],
    pricing: { 'budget-fixture': { inputPerMillion: 1000, outputPerMillion: 1000 } },
  } }, routing: { strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} } });
  await save(state, 'codeghost.agent-settings.v1', { hooksEnabled: false, projectRulesEnabled: false, skillsEnabled: false,
    autoVerifyAfterEdits: false });
  await save(state, 'codeghost.usage-budget.v1', scenario.task === undefined ? {} : { task: scenario.task });
  for (const filename of ['fixture.txt', 'first.txt', 'second.txt']) await writeFile(join(state.workspace, filename), '隔离合成文件');
  if (!scenario.compact) return;
  const workspacePath = process.platform === 'win32' ? '\\\\?\\' + state.workspace : state.workspace;
  state.originalSession = JSON.stringify({ work: [{ id: 'native-budget-session', title: '合成历史', model: 'budget-fixture',
    workspacePath, time: '', status: 'done', badge: ['done', '待执行'], meta: '', chips: [], files: [], turnCount: 1,
    messages: Array.from({ length: 9 }, () => ({ t: 'user', text: '显式合成历史记录' })) }] });
  await writeFile(kvPath(state, 'codeghost.sessions'), state.originalSession);
}

async function runProcess(state, scenario) {
  const args = ['chat', '-w', state.workspace];
  if (scenario.ordinary) args.push('--allow-write');
  if (scenario.compact) args.push('--session', 'native-budget-session');
  const child = spawn(binary, args, { cwd: state.workspace, env: cleanEnvironment(state.fixture), windowsHide: true, stdio: 'pipe' });
  state.child = child;
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  const update = inputHandler(state, scenario);
  child.stdout.setEncoding('utf8').on('data', text => { state.stdout += text; update(); });
  child.stderr.setEncoding('utf8').on('data', text => { state.stderr += text; });
  child.stdin.on('error', error => { state.failure ??= error; });
  child.stdin.write(scenario.compact ? '/compact\n' : '执行本机合成预算交互测试\n');
  const timer = setTimeout(() => { state.expired = true; child.kill(); }, 60000);
  try { state.code = await done; } finally { clearTimeout(timer); }
}

async function verifyResult(state, scenario) {
  if (state.failure) throw state.failure;
  assert.equal(state.expired, false, state.stdout + state.stderr);
  assert.equal(state.code, 0, state.stdout + state.stderr);
  assert.equal(state.exitSent, true);
  assert.equal(state.requests, scenario.requests);
  assert.equal(state.seen, scenario.actions.length);
  if (!scenario.ordinary) assert.equal(state.stdout.includes(allHint), false, '预算不能显示全部允许');
  if (scenario.name === 'zero-a-invalid') assert.match(state.stdout, /预算确认不支持全部允许/);
  if (scenario.name.startsWith('zero-')) assert.equal(state.stdout.split('每次模型请求需要单独确认').length - 1, state.seen);
  if (scenario.name === 'positive-resume') {
    assert.match(state.stdout, /追加 ¥1 额度/);
    assert.equal(state.stdout.split('工具 read_file：成功').length - 1, 1, '恢复不能重放已执行的读取');
  }
  if (scenario.forbiddenWrite) {
    await assert.rejects(stat(join(state.workspace, 'forbidden.txt')), { code: 'ENOENT' });
    assert.equal(state.requestBodies[0].tools.some(tool => tool.function.name === 'write_file'), false);
  }
  if (scenario.tightenDaily) assert.match(state.stdout, /日预算已达上限/);
  if (scenario.ordinary) for (const filename of ['first.txt', 'second.txt']) {
    assert.equal(await readFile(join(state.workspace, filename), 'utf8'), 'approved-' + filename);
  }
  if (!scenario.compact) return;
  const raw = await readFile(kvPath(state, 'codeghost.sessions'), 'utf8');
  if (!state.requests) { assert.equal(raw, state.originalSession); return; }
  assert.equal((await readFixtureSessions(state.data)).work[0].messages.length, 5);
  const ledger = JSON.parse(await readFile(kvPath(state, 'codeghost.usage-ledger.v1'), 'utf8'));
  assert.equal(ledger.entries.reduce((total, entry) => total + entry.requests, 0), 1);
  assert.equal(ledger.entries[0].purpose, 'compaction');
}

async function runScenario(scenario) {
  const fixture = await mkdtemp(join(dirname(reportPath), 'native-chat-' + scenario.name + '-'));
  const state = { fixture, workspace: join(fixture, 'project'), data: join(fixture, 'com.codeghost.app', 'persistent-kv'),
    requests: 0, seen: 0, prompts: [], requestBodies: [], stdout: '', stderr: '', busy: false, exitSent: false, expired: false };
  await mkdir(state.workspace);
  await mkdir(state.data, { recursive: true });
  await startServer(state, scenario);
  try {
    await seedFixture(state, scenario);
    await runProcess(state, scenario);
    const { code, requests, prompts, stdout, stderr, expired } = state;
    const attempt = { name: scenario.name, fixture, code, requests, prompts, stdout, stderr, expired, failure: state.failure?.message };
    attempts.push(attempt);
    await writeFile(join(fixture, 'attempt.json'), JSON.stringify(attempt, null, 2));
    await verifyResult(state, scenario);
    console.log('PASS 实际EXE ' + scenario.name + ' 请求' + requests + ' 确认' + state.seen);
  } finally {
    if (state.child && state.child.exitCode === null) state.child.kill();
    state.server.closeAllConnections();
    await new Promise(resolve => state.server.close(resolve));
  }
}

try {
  for (const scenario of scenarios) await runScenario(scenario);
  await writeFile(reportPath, JSON.stringify({ status: 'passed', binary,
    sha256: createHash('sha256').update(await readFile(binary)).digest('hex'), scenarios: attempts,
    scope: '真实发布候选EXE/内嵌QuickJS/stdin/隔离KV/受控文件；空PATH和缺外部Node；HTTP/SSE显式本机合成，不是真实Provider、GUI、OS取消或跨机验收。' }, null, 2));
} catch (error) {
  await writeFile(reportPath, JSON.stringify({ status: 'failed', binary, error: error.message, scenarios: attempts }, null, 2));
  throw error;
}
