import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

assert.ok(process.argv[2] && process.argv[3], '必须指定候选EXE和本批报告路径');
const binary = resolve(process.argv[2]);
const reportPath = resolve(process.argv[3]);
assert.ok(binary.toLowerCase().includes('.dgb-local'), '不读取或运行历史release包');
assert.ok(reportPath.toLowerCase().includes('.dgb-local'), '验收报告仅写入本地证据目录');
const slash = String.fromCharCode(92);
const newline = String.fromCharCode(10);
const extended = value => process.platform === 'win32' ? slash + slash + '?' + slash + value : value;
const scenarios = [
  { name: 'gui-ordinary-resume', restart: true },
  { name: 'gui-case-trailing', variant: true },
  { name: 'continuation-cross-format', continuation: true },
  { name: 'gui-ordinary-compact', compact: true },
  { name: 'restored-read-only', readOnly: true },
  { name: 'different-workspace', rejected: '不匹配', other: true },
  { name: 'archived-session', rejected: '归档', archived: true },
  { name: 'native-new-session', fresh: true },
];
const attempts = [];
const sessionKey = 'codeghost.sessions';
const kvPath = (state, key) => join(state.data, key.replaceAll('.', '__') + '.json');
const save = (state, key, value) => writeFile(kvPath(state, key), JSON.stringify(value));

function environment(fixture) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(key)) delete env[key];
  }
  return { ...env, PATH: '', LOCALAPPDATA: fixture, APPDATA: join(fixture, 'roaming'), USERPROFILE: fixture,
    HOME: fixture, CODEGHOST_HOME: fixture, CODEGHOST_NODE: join(fixture, 'absent-node.exe'),
    CODEGHOST_API_KEY_QWEN: 'fixture-only-not-a-secret' };
}

async function startServer(state) {
  state.server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers.authorization, 'Bearer fixture-only-not-a-secret');
      let raw = '';
      for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 2_000_000); }
      const body = JSON.parse(raw);
      state.requests.push(body);
      assert.ok(state.requests.length <= 2, '禁止意外重放或无界请求');
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: '合成会话结果；未验证真实项目。' },
        finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 1 } }) + newline + newline + 'data: [DONE]' + newline + newline);
    } catch (error) {
      state.failure ??= error;
      response.writeHead(500); response.end(); state.child?.kill();
    }
  });
  await new Promise(resolve => state.server.listen(0, '127.0.0.1', resolve));
}

function originalSession(state, scenario) {
  let workspacePath = state.workspace.replaceAll(slash, '/');
  if (scenario.variant && process.platform === 'win32') workspacePath = workspacePath.toUpperCase() + '/';
  if (scenario.other) workspacePath += '-other';
  const messages = [{ t: 'user', text: 'EXPLICIT_GUI_HISTORY_MARKER' }];
  if (scenario.compact) for (let index = 0; index < 8; index++) messages.push({ t: 'user', text: '合成早期消息' });
  return { id: 'shared-native-session', title: '隔离GUI形状会话', model: 'session-fixture', workspacePath,
    time: '', status: 'done', badge: ['done', '待执行'], meta: '', chips: [], files: [], turnCount: 1, messages,
    ...(scenario.archived ? { archivedAt: '2026-10-29T00:00:00Z' } : {}),
    ...(scenario.continuation ? { continuationState: { version: 1, sessionId: 'shared-native-session',
      taskId: 'original-task', workspace: extended(state.workspace), edits: [], commands: [],
      unresolved: ['EXPLICIT_UNRESOLVED_EVIDENCE'] } } : {}) };
}

async function seedFixture(state, scenario) {
  await save(state, 'codeghost.prefs.v1', { providerId: 'qwen', model: 'session-fixture' });
  await save(state, 'codeghost.provider-config.v1', { providers: { qwen: {
    baseUrl: 'http://127.0.0.1:' + state.server.address().port + '/v1', protocol: 'openai', models: ['session-fixture'],
  } }, routing: { strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {},
    cheapModel: { providerId: 'qwen', model: 'session-fixture' } } });
  await save(state, 'codeghost.agent-settings.v1', { hooksEnabled: false, projectRulesEnabled: false,
    skillsEnabled: false, autoVerifyAfterEdits: false });
  await save(state, 'codeghost.usage-budget.v1', {});
  state.original = JSON.stringify({ work: scenario.fresh ? [] : [originalSession(state, scenario)] });
  await writeFile(kvPath(state, sessionKey), state.original);
}

async function runProcess(state, scenario, id) {
  const args = ['chat', '-w', state.workspace];
  if (id) args.push('--session', id);
  const child = spawn(binary, args, { cwd: state.workspace, env: environment(state.fixture), windowsHide: true, stdio: 'pipe' });
  state.child = child;
  const run = { stdout: '', stderr: '', exitSent: false, expired: false };
  state.runs.push(run);
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  child.stdin.on('error', error => { state.failure ??= error; });
  child.stdout.setEncoding('utf8').on('data', text => {
    run.stdout += text;
    if ((run.stdout.split(newline + '> ').length - 1) < 2 || run.exitSent) return;
    run.exitSent = true; child.stdin.end('/exit' + newline);
  });
  child.stderr.setEncoding('utf8').on('data', text => { run.stderr += text; });
  child.stdin.write((scenario.compact ? '/compact' : '继续处理当前任务') + newline);
  const timer = setTimeout(() => { run.expired = true; child.kill(); }, 60000);
  try { run.code = await done; } finally { clearTimeout(timer); }
  if (state.failure) throw state.failure;
  assert.equal(run.expired, false, run.stdout + run.stderr);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.exitSent, true);
  return run;
}

async function verifyResult(state, scenario) {
  const raw = await readFile(kvPath(state, sessionKey), 'utf8');
  const output = state.runs[0].stdout;
  if (scenario.rejected) {
    assert.equal(state.requests.length, 0, '身份拒绝前不得访问模型');
    assert.ok(output.includes(scenario.rejected), output);
    assert.equal(raw, state.original, '拒绝不能修改原会话存储');
    return;
  }
  assert.equal(state.requests.length, 1, output);
  if (!scenario.fresh) assert.ok(JSON.stringify(state.requests[0]).includes('EXPLICIT_GUI_HISTORY_MARKER'), '恢复必须携带原历史');
  if (scenario.readOnly) assert.equal(state.requests[0].tools.some(tool => tool.function.name === 'write_file'), false);
  const saved = JSON.parse(raw).work;
  assert.equal(saved.length, 1, '不能静默分叉新的会话');
  if (scenario.fresh) {
    assert.match(saved[0].id, /^headless-/);
    assert.equal(saved[0].workspacePath, extended(state.workspace));
  }
  else assert.equal(saved[0].id, 'shared-native-session');
  if (!scenario.fresh) assert.equal(saved[0].workspacePath, JSON.parse(state.original).work[0].workspacePath, '只比较，不迁移历史路径');
  if (scenario.compact) assert.equal(saved[0].messages.length, 5);
  if (scenario.continuation) {
    assert.equal(saved[0].continuationState.taskId, 'original-task');
    assert.ok(saved[0].continuationState.unresolved.includes('EXPLICIT_UNRESOLVED_EVIDENCE'));
  }
  if (!scenario.restart) return;
  await runProcess(state, scenario, saved[0].id);
  assert.equal(state.requests.length, 2);
  const restarted = JSON.parse(await readFile(kvPath(state, sessionKey), 'utf8')).work;
  assert.equal(restarted.length, 1);
  assert.equal(restarted[0].id, saved[0].id);
  assert.ok(restarted[0].messages.length > saved[0].messages.length);
  assert.ok(JSON.stringify(state.requests[1]).includes('合成会话结果'), '独立进程重启必须读取上次结果');
}

async function runScenario(scenario) {
  const fixture = await mkdtemp(join(dirname(reportPath), 'session-' + scenario.name + '-'));
  const state = { fixture, workspace: join(fixture, 'project 中文'), data: join(fixture, 'com.codeghost.app', 'persistent-kv'),
    requests: [], runs: [] };
  await mkdir(state.workspace);
  await mkdir(state.data, { recursive: true });
  await startServer(state);
  const attempt = { name: scenario.name, fixture, status: 'running', runs: state.runs };
  attempts.push(attempt);
  try {
    await seedFixture(state, scenario);
    await runProcess(state, scenario, scenario.fresh ? undefined : 'shared-native-session');
    await verifyResult(state, scenario);
    attempt.status = 'passed';
    console.log('PASS 实际EXE ' + scenario.name + ' 请求' + state.requests.length);
  } catch (error) {
    attempt.status = 'failed'; attempt.error = error.message; throw error;
  } finally {
    attempt.requests = state.requests.length;
    await writeFile(join(fixture, 'attempt.json'), JSON.stringify(attempt, null, 2));
    if (state.child && state.child.exitCode === null) state.child.kill();
    state.server.closeAllConnections();
    await new Promise(resolve => state.server.close(resolve));
  }
}

try {
  for (const scenario of scenarios) await runScenario(scenario);
  await writeFile(reportPath, JSON.stringify({ status: 'passed', binary,
    sha256: createHash('sha256').update(await readFile(binary)).digest('hex'), scenarios: attempts,
    scope: '真实候选EXE/内嵌QuickJS/stdin/隔离KV及独立进程重启；空PATH、缺外部Node。GUI形状存储与HTTP/SSE显式本机合成，不是真实Tauri、Provider、UNC共享实机或跨机验收。' }, null, 2));
} catch (error) {
  await writeFile(reportPath, JSON.stringify({ status: 'failed', binary, error: error.message, scenarios: attempts }, null, 2));
  throw error;
}
