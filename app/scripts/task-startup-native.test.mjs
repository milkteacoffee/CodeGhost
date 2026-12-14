import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';

// 只接受调用方明确提供的当前候选；个人配置、凭据库和真实供应商均不作为夹具。
const executable = process.env.CODEGHOST_NATIVE_EXE;
const expected = process.env.CODEGHOST_NATIVE_EXPECTED_SHA;
assert.ok(executable && path.isAbsolute(executable), '必须指定当前原生候选绝对路径');
assert.match(expected ?? '', /^[a-f0-9]{64}$/, '必须绑定当前候选SHA-256');
assert.equal(createHash('sha256').update(await readFile(executable)).digest('hex'), expected);
const evidence = path.resolve(import.meta.dirname, '../../.dgb-local/task-startup-native');
await mkdir(evidence, { recursive: true });
const root = await mkdtemp(path.join(evidence, 'case-'));
assert.equal(path.dirname(await realpath(root)), await realpath(evidence));
let failed = false;
let requests = 0;
const serverErrors = [];
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.headers.authorization, 'Bearer fixture-task-startup-key');
    let raw = '';
    for await (const chunk of request) raw += chunk;
    assert.equal(JSON.parse(raw).model, 'fixture-task-startup-model');
    requests += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'STARTUP_OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2 } }) + '\n\ndata: [DONE]\n\n');
  } catch (error) { serverErrors.push(error); response.writeHead(500); response.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const run = promisify(execFile);

after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  if (!failed) await rm(root, { recursive: true });
});

for (const allowWrite of [false, true]) test(allowWrite
  ? '真实原生写宿主先保存检查点再请求模型，后续进程可读取存储'
  : '真实原生只读主任务不继承机器和电脑偏好，模型请求可达', async () => {
  try {
    const data = path.join(root, allowWrite ? 'writer' : 'reader');
    const local = path.join(data, 'local');
    const app = path.join(local, 'com.codeghost.app');
    const storage = path.join(app, 'persistent-kv');
    const workspace = path.join(data, 'workspace');
    await mkdir(storage, { recursive: true }); await mkdir(workspace);
    const save = (key, value) => writeFile(path.join(storage, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
    await save('codeghost.prefs.v1', { providerId: 'oneapi', model: 'fixture-task-startup-model',
      executionAccess: { accessScope: allowWrite ? 'project' : 'machine', computerEnabled: !allowWrite } });
    await save('codeghost.provider-config.v1', { providers: { oneapi: { enabled: true,
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', protocol: 'openai',
      models: ['fixture-task-startup-model'], modelCapabilities: { 'fixture-task-startup-model': { tools: true } } } } });
    await save('codeghost.model-routing.v1', { strategy: 'standard', failoverEnabled: false });
    await save('codeghost.agent-settings.v1', { hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false, webSearchEnabled: false, mcpServers: [] });
    const env = { ...process.env, LOCALAPPDATA: local, APPDATA: path.join(data, 'roaming'),
      CODEGHOST_API_KEY_ONEAPI: 'fixture-task-startup-key', NO_PROXY: '127.0.0.1,localhost' };
    const args = ['run', '--prompt', 'Reply STARTUP_OK.', '--workspace', workspace, '--max-rounds', '1', '--output-format', 'json',
      ...(allowWrite ? ['--allow-write'] : [])];
    const probe = await run(executable, ['provider', 'test', 'oneapi'], { cwd: workspace, env, windowsHide: true, timeout: 45000 });
    assert.equal(JSON.parse(probe.stdout).success, true, '本地合成供应商须先单独探测通过');
    const before = requests;
    const result = await run(executable, args, { cwd: workspace, env, windowsHide: true, timeout: 90000, maxBuffer: 1048576 });
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.success, true, payload.error);
    assert.match(payload.text ?? payload.result ?? '', /STARTUP_OK/);
    assert.equal(requests, before + 1);
    assert.deepEqual(serverErrors, []);
    const names = await readdir(storage);
    assert.ok(names.some(name => name.startsWith('codeghost__continuation__') && name.includes('__history__')));
    assert.ok(names.some(name => name.startsWith('codeghost__kv-migrated-sha256__')));
    // 第二个原生进程必须成功读取上一个进程写下的目录和历史，不依赖JS内存。
    const listed = await run(executable, ['provider', 'list'], { cwd: workspace, env, windowsHide: true, timeout: 30000 });
    assert.equal(JSON.parse(listed.stdout).success, true);
  } catch (error) { failed = true; throw error; }
});
