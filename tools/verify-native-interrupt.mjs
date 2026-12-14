import assert from 'node:assert/strict';
import { readFixtureSessions } from './native-fixture-history.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseInterruptOptions, buildInterruptEnvironment, verifyInterruptHash, validateInterruptEvidence,
  FIRST_PROMPT, RECOVERY_PROMPT, FINAL_PROMPT, RECOVERY_TEXT, FIXTURE_KEY, CLOSE_TIMEOUT_MS,
} from './native-interrupt-contract.mjs';

const exec = promisify(execFile);
const options = parseInterruptOptions(process.argv.slice(2));
assert.equal(process.platform, 'win32', '此验收需要真实Windows控制台');
const selectedBinary = await realpath(options.binary);
assert.ok((await stat(selectedBinary)).isFile(), '候选EXE不存在');
const hash = createHash('sha256').update(await readFile(selectedBinary)).digest('hex');
verifyInterruptHash(hash, options.sha256);
await mkdir(dirname(options.report), { recursive: true });
await mkdir(options.report);
const environment = buildInterruptEnvironment(process.env, options.report);
for (const directory of [environment.APPDATA, environment.LOCALAPPDATA, environment.TEMP,
  environment.CODEGHOST_HOME, join(options.report, 'workspace')]) {
  await mkdir(directory, { recursive: true });
}
const data = join(environment.LOCALAPPDATA, options.identifier, 'persistent-kv');
await mkdir(data, { recursive: true });
await writeFile(join(options.report, 'fixture-config.json'), JSON.stringify({ environment,
  firstPrompt: FIRST_PROMPT, recoveryPrompt: RECOVERY_PROMPT, finalPrompt: FINAL_PROMPT,
  recoveryText: RECOVERY_TEXT }, null, 2));
const requests = [];
const connections = new Set();
const pendingWrites = new Set();
let serverFailure;

function recordFile(name, value) {
  const task = writeFile(join(options.report, name), JSON.stringify(value, null, 2));
  pendingWrites.add(task);
  task.catch(error => { serverFailure ??= error; }).finally(() => pendingWrites.delete(task));
}

function observeClose(request, response, record) {
  const saveClosed = () => {
    if (record.socketClosedAt && record.responseClosedAt) {
      recordFile('request-' + record.id + '-closed.json', record);
    }
  };
  request.socket.once('close', () => { record.socketClosedAt = Date.now(); saveClosed(); });
  response.once('close', () => { record.responseClosedAt = Date.now(); saveClosed(); });
}

async function handleRequest(request, response) {
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.headers.authorization, 'Bearer ' + FIXTURE_KEY);
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    assert.ok(raw.length < 1024 * 1024, '合成请求体超过夹具上限');
  }
  const body = JSON.parse(raw);
  assert.equal(body.model, 'qwen-plus');
  assert.equal(body.stream, true);
  const record = { id: requests.length + 1, completed: false,
    users: body.messages.filter(message => message.role === 'user').map(message => String(message.content)) };
  record.assistantTexts = body.messages.filter(message => message.role === 'assistant')
    .map(message => String(message.content));
  requests.push(record);
  observeClose(request, response, record);
  recordFile('request-' + record.id + '-body.json', body);
  assert.ok(record.id <= (options.scenario === 'chat' ? 3 : 1), '出现取消后隐式重试');
  response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
  if (options.scenario === 'chat' && record.id === 2) {
    assert.ok(record.users.includes(FIRST_PROMPT) && record.users.includes(RECOVERY_PROMPT), '恢复请求丢失会话');
    record.completed = true;
    response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: RECOVERY_TEXT },
      finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  } else {
    response.write(': awaiting real console cancellation\n\n');
  }
  record.readyAt = Date.now();
  await writeFile(join(options.report, 'request-' + record.id + '-ready'), 'ready');
}

const server = createServer((request, response) => {
  handleRequest(request, response).catch(error => {
    serverFailure ??= error;
    if (!response.headersSent) { response.writeHead(500); }
    response.end('fixture assertion failed');
  });
});
server.requestTimeout = 10_000;
server.headersTimeout = 10_000;
server.on('connection', socket => {
  connections.add(socket);
  socket.once('close', () => connections.delete(socket));
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const readJson = async filename => JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
let result;
try {
  await writeFile(join(data, 'codeghost__prefs__v1.json'), JSON.stringify({ providerId: 'qwen', model: 'qwen-plus' }));
  await writeFile(join(data, 'codeghost__provider-config__v1.json'), JSON.stringify({ providers: { qwen: {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', localAuth: true, protocol: 'openai', models: ['qwen-plus'],
  } } }));
  await writeFile(join(options.report, 'identity.json'), JSON.stringify({ ...options,
    selectedBinary, actualSha256: hash, startedAt: new Date().toISOString() }, null, 2));
  const helper = fileURLToPath(new URL('./native-console-fixture.ps1', import.meta.url));
  const powershell = join(environment.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const controller = await exec(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper,
    '-Binary', selectedBinary, '-Fixture', options.report, '-Identifier', options.identifier,
    '-Scenario', options.scenario], { windowsHide: true, timeout: 85_000, env: environment });
  await writeFile(join(options.report, 'launcher-output.txt'), controller.stdout);
  await writeFile(join(options.report, 'launcher-error.txt'), controller.stderr);
  const deadline = Date.now() + CLOSE_TIMEOUT_MS;
  while (connections.size && Date.now() < deadline) { await delay(25); }
  await delay(500);
  if (serverFailure) { throw serverFailure; }
  assert.equal(connections.size, 0, '中断后仍有TCP连接存活');
  const report = await readJson(join(options.report, 'console-result.json'));
  const sessions = await readFixtureSessions(data);
  const verified = validateInterruptEvidence({ scenario: options.scenario, report, requests, sessions });
  verifyInterruptHash(createHash('sha256').update(await readFile(selectedBinary)).digest('hex'), hash);
  result = { success: true, ...options, actualSha256: hash, ...verified,
    boundary: '真实Windows控制台事件与当前EXE；HTTP模型及stdin输入为合成；不证明真实Provider、键盘或命令后代取消' };
} catch (error) {
  result = { success: false, ...options, actualSha256: hash, error: String(error.message) };
  process.exitCode = 1;
} finally {
  await Promise.all([...pendingWrites]);
  await writeFile(join(options.report, 'network.json'), JSON.stringify(requests, null, 2));
  await writeFile(join(options.report, 'result.json'), JSON.stringify(result, null, 2));
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}
console.log(JSON.stringify(result));
