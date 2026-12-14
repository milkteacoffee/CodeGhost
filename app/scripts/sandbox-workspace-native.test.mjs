import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, access, readdir, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

assert.ok(process.argv[2], '必须显式提供隔离候选EXE');
assert.ok(process.argv[3], '必须显式提供自有空测试目录，不使用用户项目');
assert.ok(['allowed', 'denied'].includes(process.argv[4]), '必须声明预期allowed或denied');
const binary = resolve(process.argv[2]);
const workspace = resolve(process.argv[3]);
const denied = process.argv[4] === 'denied';
const fixture = await mkdtemp(join(tmpdir(), 'codeghost-sandbox-diagnosis-'));
const marker = join(workspace, 'codeghost-sandbox-command-started.txt');
await access(workspace);
const workspaceInfo = await lstat(workspace);
assert.ok(workspaceInfo.isDirectory() && !workspaceInfo.isSymbolicLink(), '测试目录必须为真实目录');
assert.equal((await readdir(workspace)).length, 0, '测试目录必须为空，不得用于已有用户项目');
await assert.rejects(() => access(marker));
const data = join(fixture, 'com.codeghost.app/persistent-kv');
await mkdir(data, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(key)) delete env[key];
}
Object.assign(env, { PATH: '', LOCALAPPDATA: fixture, APPDATA: join(fixture, 'roaming'), USERPROFILE: fixture,
  HOME: fixture, CODEGHOST_HOME: fixture, CODEGHOST_NODE: join(fixture, 'missing-node.exe'),
  CODEGHOST_API_KEY_QWEN: 'fixture-only-not-a-secret' });
let requests = 0;
let observed;
let serverError;
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer fixture-only-not-a-secret');
    let raw = '';
    for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 2_000_000); }
    const body = JSON.parse(raw);
    const round = requests++;
    assert.ok(round < (denied ? 2 : 3), '不应重复尝试失败命令或绕过沙箱');
    let delta;
    if (round === 0) {
      delta = { tool_calls: [{ index: 0, id: 'sandbox-diagnosis', type: 'function', function: {
        name: 'exec_command', arguments: JSON.stringify({ cmd: join(process.env.SystemRoot, 'System32/cmd.exe'),
          args: ['/d', '/c', 'echo SANDBOX_DIAGNOSTIC_EXECUTED>codeghost-sandbox-command-started.txt'],
          timeout_secs: 10, verification: false }),
      } }] };
    } else {
      observed = body.messages.find(message => message.role === 'tool'
        && message.tool_call_id === (round === 1 ? 'sandbox-diagnosis' : 'sandbox-verification'))?.content;
      assert.equal(typeof observed, 'string');
      if (denied) {
        assert.match(observed, /SANDBOX_WORKSPACE_PREPARATION_FAILED:/);
        assert.match(observed, /错误码 5/);
        assert.match(observed, /命令尚未启动/);
        assert.match(observed, /不是模型或网络故障/);
        assert.match(observed, /不会自动提权/);
        assert.match(observed, /不会自动关闭沙箱/);
        assert.doesNotMatch(observed, /。\+\s|；\+\s/);
        await assert.rejects(() => access(marker));
      } else {
        assert.ok((await readFile(marker, 'utf8')).includes('SANDBOX_DIAGNOSTIC_EXECUTED'));
      }
      if (!denied && round === 1) {
        delta = { tool_calls: [{ index: 0, id: 'sandbox-verification', type: 'function', function: {
          name: 'exec_command', arguments: JSON.stringify({ cmd: join(process.env.SystemRoot, 'System32/cmd.exe'),
            args: ['/d', '/c', 'type codeghost-sandbox-command-started.txt'], timeout_secs: 10, verification: true }),
        } }] };
      } else {
        if (!denied) assert.match(observed, /SANDBOX_DIAGNOSTIC_EXECUTED/);
        delta = { content: denied ? '命令在沙箱准备阶段被目录权限拒绝，未启动且未验证通过，请检查本地项目目录。'
          : '内置系统命令已实际执行，文件标记已写入并验证。' };
      }
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })
      + '\n\ndata: [DONE]\n\n');
  } catch (error) {
    serverError ??= error;
    response.writeHead(500);
    response.end('{"error":{"message":"sandbox fixture assertion failed"}}');
  }
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
try {
  const save = (key, value) => writeFile(join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
  await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen-plus' });
  await save('codeghost.provider-config.v1', { providers: { qwen: {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', protocol: 'openai', models: ['qwen-plus'],
  } } });
  const child = spawn(binary, ['run', '-p', '执行一次系统命令验证工作区可写性，不修改权限、不重试、不关闭沙箱。',
    '--allow-write', '-o', 'stream-json', '--max-rounds', '3'],
  { cwd: workspace, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const deadline = setTimeout(() => child.kill(), 45_000);
  let exitCode;
  try { exitCode = await new Promise((resolveExit, reject) => {
    child.once('error', reject); child.once('close', resolveExit);
  }); } finally { clearTimeout(deadline); }
  await writeFile(join(fixture, 'stdout.ndjson'), stdout);
  await writeFile(join(fixture, 'stderr.log'), stderr);
  if (serverError) throw serverError;
  assert.equal(requests, denied ? 2 : 3);
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const final = events.at(-1);
  assert.equal(final.type, 'result');
  assert.equal(exitCode, denied ? 1 : 0, stdout + stderr);
  assert.equal(final.exitCode, exitCode);
  assert.equal(final.success, !denied);
  if (denied) await assert.rejects(() => access(marker));
  console.log(JSON.stringify({ status: 'passed', binary, workspace, fixture, expected: denied ? 'denied' : 'allowed',
    requests, exitCode, commandStarted: !denied, toolFeedback: observed,
    scope: '本机真实EXE与Windows Low IL、真实文件系统；HTTP合成、空PATH/缺Node，非真实GUI、供应商或跨机验收。拒绝用例不修改DACL、不提权、不关闭沙箱。' }, null, 2));
} finally {
  server.closeAllConnections();
  await new Promise(resolveClose => server.close(resolveClose));
}
