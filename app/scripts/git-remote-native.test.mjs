import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { mkdir, mkdtemp, readFile, writeFile, access } from 'node:fs/promises';
import path from 'node:path';

assert.equal(process.platform, 'win32', '此专项验证 Windows 原生沙箱');
assert.ok(process.argv[2] && process.argv[3], '必须提供本轮候选 EXE 和独立证据目录');
const binary = path.resolve(process.argv[2]);
const evidence = path.resolve(process.argv[3]);
await access(binary);
await mkdir(evidence, { recursive: true });
const fixtureParent = path.resolve(process.argv[5] || evidence);
await mkdir(fixtureParent, { recursive: true });
const fixture = await mkdtemp(path.join(fixtureParent, 'fixture-'));
const workspace = path.join(fixture, 'workspace');
const home = path.join(fixture, 'home');
const remotes = path.join(fixture, 'remotes');
const seed = path.join(fixture, 'seed');
for (const directory of [workspace, home, remotes, seed]) await mkdir(directory);
const env = {};
for (const name of ['PATH', 'SystemRoot', 'SystemDrive', 'WINDIR', 'ComSpec', 'PATHEXT', 'OS']) {
  const key = Object.keys(process.env).find(key => key.toLowerCase() === name.toLowerCase());
  if (key) env[name] = process.env[key];
}
Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'),
  LOCALAPPDATA: path.join(home, 'AppData/Local'), TEMP: path.join(fixture, 'temp'), TMP: path.join(fixture, 'temp'),
  CODEGHOST_HOME: home, CODEGHOST_API_KEY_QWEN: 'fixture-only-not-a-secret' });
for (const directory of [env.APPDATA, env.LOCALAPPDATA, env.TEMP]) await mkdir(directory, { recursive: true });

function run(program, args, cwd = fixture) {
  const result = spawnSync(program, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return result.stdout.trim();
}
const gitExec = run('git', ['--exec-path']);
const gitBinary = path.resolve(gitExec, '../../../cmd/git.exe');
const openssl = path.resolve(gitExec, '../../../usr/bin/openssl.exe');
const backend = path.join(gitExec, 'git-http-backend.exe');
await Promise.all([gitBinary, openssl, backend].map(file => access(file)));
const git = (cwd, args) => run(gitBinary, ['-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false',
  '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-C', cwd, ...args]);
const remote = path.join(remotes, 'fixture.git');
await mkdir(remote);
git(seed, ['init', '--template=', '-b', 'main']);
git(remote, ['init', '--bare', '--template=', '-b', 'main']);
await writeFile(path.join(seed, '.gitattributes'), '* -text\n');
await writeFile(path.join(seed, 'sample.txt'), 'first\n');
git(seed, ['add', '.']); git(seed, ['commit', '-m', 'first']);
git(seed, ['remote', 'add', 'origin', remote]); git(seed, ['push', '-u', 'origin', 'main']);
const certificate = path.join(fixture, 'fixture-ca.pem');
const privateKey = path.join(fixture, 'fixture-key.pem');
run(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', privateKey, '-out', certificate,
  '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1']);
// 仅此测试 HOME 信任自有 CA；不关闭 TLS 校验，也不读取用户 Git 配置。
await writeFile(path.join(home, '.gitconfig'), '[http]\n\tsslBackend = openssl\n\tsslCAInfo = '
  + JSON.stringify(certificate.replaceAll('\\', '/')) + '\n[credential]\n\thelper =\n');

const requests = [];
let serverError;
const httpsServer = createHttpsServer({ key: await readFile(privateKey), cert: await readFile(certificate) }, (request, response) => {
  const url = new URL(request.url, 'https://127.0.0.1');
  requests.push({ method: request.method, pathname: url.pathname });
  const child = spawn(backend, [], { cwd: remotes, env: { ...env, GIT_PROJECT_ROOT: remotes,
    GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: decodeURIComponent(url.pathname), QUERY_STRING: url.search.slice(1),
    REQUEST_METHOD: request.method, CONTENT_TYPE: request.headers['content-type'] || '',
    CONTENT_LENGTH: request.headers['content-length'] || '', SERVER_PROTOCOL: 'HTTP/1.1', REMOTE_ADDR: '127.0.0.1' },
  windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks = []; let size = 0; let stderr = '';
  const timer = setTimeout(() => child.kill(), 15_000);
  child.stdout.on('data', chunk => { size += chunk.length; chunks.push(chunk); if (size > 2_000_000) child.kill(); });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('error', error => { serverError ??= error; response.destroy(error); });
  child.on('close', code => {
    clearTimeout(timer);
    try {
      assert.equal(code, 0, stderr); assert.ok(size < 2_000_000);
      const raw = Buffer.concat(chunks); const end = raw.indexOf('\r\n\r\n'); assert.ok(end >= 0);
      const headers = {};
      for (const line of raw.subarray(0, end).toString('ascii').split('\r\n')) {
        const colon = line.indexOf(':'); assert.ok(colon > 0);
        headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
      }
      const status = Number.parseInt(headers.status || '200', 10); delete headers.status;
      response.writeHead(status, headers); response.end(raw.subarray(end + 4));
    } catch (error) { serverError ??= error; response.destroy(error); }
  });
  request.pipe(child.stdin);
});
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await listen(httpsServer);
const url = 'https://127.0.0.1:' + httpsServer.address().port + '/fixture.git';
let active;
const records = [];
const modelServer = createHttpServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer fixture-only-not-a-secret');
    let raw = '';
    for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 2_000_000); }
    const body = JSON.parse(raw); const round = active.round++;
    assert.ok(round < (active.success ? 3 : 2), '不得自动重试或绕过沙箱');
    let delta;
    if (round === 0) {
      assert.ok(body.tools.some(tool => tool.function.name === active.tool));
      assert.ok(JSON.stringify(body.messages).includes('codeghost-debug'), '原生包必须包含实际内置技能目录');
      delta = { tool_calls: [{ index: 0, id: 'remote-git-fixture', type: 'function', function: {
        name: active.tool, arguments: JSON.stringify(active.args),
      } }] };
    } else {
      const observed = body.messages.find(message => message.role === 'tool'
        && message.tool_call_id === (round === 1 ? 'remote-git-fixture' : 'verify-git-fixture'))?.content;
      assert.equal(typeof observed, 'string');
      await writeFile(path.join(evidence, active.label + '-tool-' + round + '.txt'), observed);
      assert.doesNotMatch(observed, /Git 网络下载尚未支持命令沙箱/);
      active.feedback.push(observed);
      if (round === 1 && active.success) {
        assert.match(observed, /Tool 1 succeeded/, observed);
        assert.doesNotMatch(observed, /"success"\s*:\s*false/);
        assert.equal(await readFile(path.join(active.repoPath, 'sample.txt'), 'utf8'), active.text);
        delta = { tool_calls: [{ index: 0, id: 'verify-git-fixture', type: 'function', function: {
          name: active.largeParent ? 'git_list_commits' : 'exec_command',
          arguments: JSON.stringify(active.largeParent ? { repo_path: active.repoPath, limit: 1 } : { cmd: gitBinary,
            args: ['-C', active.repoPath, 'rev-parse', 'HEAD'], timeout_secs: 15, verification: true }),
        } }] };
      } else {
        if (active.success) {
          assert.match(observed, /Tool 1 succeeded/);
          if (!active.largeParent) assert.match(observed, /"sandboxed"\s*:\s*true/);
          assert.ok(observed.includes(active.head));
        }
        else { assert.match(observed, active.error); }
        delta = { content: active.success ? 'Git 操作和受限验证已完成。' : 'Git 操作已拒绝，原文件保留。' };
      }
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })
      + '\n\ndata: [DONE]\n\n');
  } catch (error) { serverError ??= error; response.writeHead(500); response.end('{"error":{"message":"fixture assertion failed"}}'); }
});
await listen(modelServer);
const identifier = process.argv[4] || 'com.codeghost.app';
assert.ok(['com.codeghost.app', 'com.codeghost.dev'].includes(identifier));
const data = path.join(env.LOCALAPPDATA, identifier, 'persistent-kv'); await mkdir(data, { recursive: true });
const save = (key, value) => writeFile(path.join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen-plus',
  executionAccess: { accessScope: 'project', computerEnabled: false } });
await save('codeghost.provider-config.v1', { providers: { qwen: {
  baseUrl: 'http://127.0.0.1:' + modelServer.address().port + '/v1', protocol: 'openai', models: ['qwen-plus'],
} } });

async function agent(input) {
  active = { ...input, round: 0, feedback: [] };
  const child = spawn(binary, ['run', '-p', '按指示执行一次 Git 操作并验证，失败就保留现场。',
    '--allow-write', '-o', 'stream-json', '--max-rounds', '3'],
  { cwd: workspace, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill(), 60_000);
  const started = Date.now();
  let exitCode;
  try { exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
  finally { clearTimeout(timer); }
  await writeFile(path.join(evidence, input.label + '.ndjson'), stdout);
  await writeFile(path.join(evidence, input.label + '.stderr.log'), stderr);
  if (serverError) throw serverError;
  assert.equal(active.round, input.success ? 3 : 2, stdout + stderr);
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const operations = events.filter(event => event.type === 'tool' && event.tool === input.tool);
  assert.equal(operations.length, 1); assert.equal(operations[0].success, input.success);
  // 已处理的拒绝可以完成对话，但必须保留工具失败事实，不能宣称 Git 成功。
  const final = events.at(-1);
  assert.equal(exitCode, 0, stdout + stderr);
  assert.equal(final.type, 'result'); assert.equal(final.success, true);
  if (!input.success) assert.match(final.text, /拒绝/);
  records.push({ ...active, error: input.error?.source, exitCode, elapsedMs: Date.now() - started });
}
try {
  const cloned = path.join(workspace, '受限 clone project');
  await agent({ label: 'https-clone', tool: 'git_clone', args: { url, repo_path: cloned, timeout_secs: 20 },
    repoPath: cloned, success: true, text: 'first\n', head: git(seed, ['rev-parse', 'HEAD']) });
  await writeFile(path.join(seed, 'sample.txt'), 'second\n'); git(seed, ['commit', '-am', 'second']); git(seed, ['push']);
  await agent({ label: 'https-pull', tool: 'git_pull', args: { repo_path: cloned, timeout_secs: 20 },
    repoPath: cloned, success: true, text: 'second\n', head: git(seed, ['rev-parse', 'HEAD']) });
  assert.equal(git(cloned, ['rev-parse', 'HEAD']), git(seed, ['rev-parse', 'HEAD']));
  await writeFile(path.join(cloned, 'sample.txt'), 'preserve local\n');
  const before = requests.length;
  await agent({ label: 'dirty-pull', tool: 'git_pull', args: { repo_path: cloned }, success: false, error: /未提交或未跟踪/ });
  assert.equal(requests.length, before); assert.equal(await readFile(path.join(cloned, 'sample.txt'), 'utf8'), 'preserve local\n');
  // 大父项目中，克隆／拉取不应递归授权同级工程；只读提交工具独立核对HEAD。
  const unrelated = path.join(workspace, 'unrelated-existing-project'); await mkdir(unrelated);
  for (let start = 0; start < 30_000; start += 100) {
    await Promise.all(Array.from({ length: 100 }, (_, offset) => writeFile(path.join(unrelated, 'dependency-' + (start + offset)), '')));
  }
  const small = path.join(workspace, 'small-download');
  await agent({ label: 'large-parent-clone', tool: 'git_clone', args: { url, repo_path: small, timeout_secs: 2 },
    repoPath: small, largeParent: true, success: true, text: 'second\n', head: git(seed, ['rev-parse', 'HEAD']) });
  await writeFile(path.join(seed, 'sample.txt'), 'third\n'); git(seed, ['commit', '-am', 'third']); git(seed, ['push']);
  await agent({ label: 'large-parent-pull', tool: 'git_pull', args: { repo_path: small, timeout_secs: 2 },
    repoPath: small, largeParent: true, success: true, text: 'third\n', head: git(seed, ['rev-parse', 'HEAD']) });
  assert.equal(git(small, ['rev-parse', 'HEAD']), git(seed, ['rev-parse', 'HEAD']));
  assert.equal(await readFile(path.join(cloned, 'sample.txt'), 'utf8'), 'preserve local\n');
  assert.ok(requests.some(request => request.method === 'POST' && request.pathname.endsWith('/git-upload-pack')));
  const report = { status: 'passed', binary, fixture, records, requests,
    scope: '准确 Windows 候选的原生 Agent、项目范围沙箱、真实 Git HTTPS 克隆和快进拉取、自有 CA TLS 校验、脏文件保留、三万个无关同级文件下两秒Git时限；模型端点为合成，不使用 IDEA、不验证第三方账号认证或 GUI。' };
  await writeFile(path.join(evidence, 'verification.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, operations: records.length, httpsRequests: requests.length, evidence }));
} finally {
  for (const server of [modelServer, httpsServer]) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
