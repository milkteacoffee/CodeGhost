// 验证正式 EXE 的本地 HTTP -> Agent -> 文件工具 -> 会话链路。
// Node 仅用于测试驱动；被测 EXE 的 PATH 为空，且外部 Node 路径不可用。
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const binary = resolve(process.argv[2] || 'app/src-tauri/target/debug/codeghost.exe');
const appIdentifier = process.argv[3] || 'com.codeghost.dev';
assert.ok(['com.codeghost.dev', 'com.codeghost.app'].includes(appIdentifier));
const fixture = await mkdtemp(join(tmpdir(), 'codeghost-native-http-'));
const content = '仅存在于隔离文件中的鹈鹕：' + crypto.randomUUID();
let requests = 0;
let serverError;
let probeMode = '';
let probes = 0;
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer fixture-only-not-a-secret');
    let raw = '';
    for await (const chunk of request) {
      raw += chunk;
      assert.ok(raw.length < 1024 * 1024, '请求体超出夹具限制');
    }
    const body = JSON.parse(raw);
    assert.equal(body.model, 'qwen-plus');
    assert.equal(body.stream, true);
    if (probeMode) {
      probes++;
      assert.equal(body.max_tokens, 1);
      assert.equal(body.tools?.length ?? 0, 0);
      if (probeMode === 'failure') {
        response.writeHead(401, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'fixture-sensitive-upstream-error' } }));
      } else {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      }
      return;
    }
    const round = requests++;
    assert.ok(round < 2, '出现意外重试或额外请求');
    let delta;
    if (round === 0) {
      delta = { tool_calls: [{ index: 0, id: 'read-fixture', type: 'function', function: {
        name: 'read_file', arguments: JSON.stringify({ path: 'sample.txt' }),
      } }] };
    } else {
      const tool = body.messages.find(item => item.role === 'tool' && item.tool_call_id === 'read-fixture');
      assert.ok(tool?.content.includes(content), '第二轮缺少真实文件工具结果');
      delta = { content: '已读取隔离文件，原生链路通过。' };
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: round === 0 ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  } catch (error) {
    serverError = error;
    response.writeHead(500);
    response.end('{"error":{"message":"fixture assertion failed"}}');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  const data = join(fixture, appIdentifier, 'persistent-kv');
  await mkdir(data, { recursive: true });
  const save = (key, value) => writeFile(join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
  await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen-plus' });
  await save('codeghost.provider-config.v1', { providers: { qwen: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, protocol: 'openai', models: ['qwen-plus'],
  } } });
  await writeFile(join(fixture, 'sample.txt'), content);
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(PATH|LOCALAPPDATA|CODEGHOST_API_KEY_.*)$/i.test(key)) delete env[key];
  }
  Object.assign(env, { PATH: '', LOCALAPPDATA: fixture, CODEGHOST_HOME: fixture,
    CODEGHOST_NODE: join(fixture, 'missing-node.exe'), CODEGHOST_API_KEY_QWEN: 'fixture-only-not-a-secret' });
  const diagnosis = await promisify(execFile)(binary, ['doctor'], {
    cwd: fixture, env, windowsHide: true, timeout: 15000, encoding: 'utf8',
  });
  const diagnosticReport = JSON.parse(diagnosis.stdout);
  assert.equal(diagnosticReport.exitCode, 0);
  assert.equal(diagnosticReport.data.readiness.provider.configured, true);
  assert.equal(diagnosticReport.data.readiness.provider.toolCallSupport, 'unknown');
  assert.equal(requests, 0, 'doctor 不得向供应商发请求');
  assert.ok(!diagnosis.stdout.includes('fixture-only-not-a-secret') && !diagnosis.stderr.includes('fixture-only-not-a-secret'));
  await writeFile(join(fixture, 'doctor.json'), diagnosis.stdout);
  const child = spawn(binary, ['run', '-p', '读取 sample.txt 并简短报告内容', '-o', 'stream-json', '--max-rounds', '3', '--api-key', 'lower-priority-fixture-key'], {
    cwd: fixture, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const timeout = setTimeout(() => child.kill(), 30000);
  let code;
  try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
  finally { clearTimeout(timeout); }
  await writeFile(join(fixture, 'stdout.ndjson'), stdout);
  await writeFile(join(fixture, 'stderr.log'), stderr);
  if (serverError) throw serverError;
  assert.equal(code, 0, `原生 EXE 失败：${stdout}\n${stderr}`);
  assert.equal(requests, 2);
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const results = events.filter(event => event.type === 'result');
  assert.equal(results.length, 1, '必须恰好一个最终结果');
  assert.equal(events.at(-1).type, 'result');
  assert.equal(results[0].exitCode, 0);
  assert.equal(results[0].success, true);
  assert.match(results[0].text, /原生链路通过/);
  const sessions = JSON.parse(await readFile(join(data, 'codeghost__sessions.json'), 'utf8'));
  assert.equal(sessions.work.length, 1);
  assert.ok(JSON.stringify(sessions.work[0]).includes('原生链路通过'), '会话未保存最终回答');
  assert.ok(!JSON.stringify(sessions).includes('fixture-only-not-a-secret'), '凭据不应落入会话');
  assert.ok(!stdout.includes('fixture-only-not-a-secret') && !stderr.includes('fixture-only-not-a-secret'), '凭据不应出现在输出');
  assert.ok(!JSON.stringify(sessions).includes('lower-priority-fixture-key') && !stdout.includes('lower-priority-fixture-key') && !stderr.includes('lower-priority-fixture-key'), '参数凭据不应落盘或输出');
  assert.match(stderr, /shell 历史和进程列表/, '参数凭据应显示安全警告');
  assert.equal(await readFile(join(fixture, 'sample.txt'), 'utf8'), content, '只读任务改变了文件');
  const listed = await promisify(execFile)(binary, ['provider', 'list'], { cwd: fixture, env, windowsHide: true, timeout: 15000 });
  assert.ok(JSON.parse(listed.stdout).providers.some(provider => provider.id === 'qwen' && provider.connectionComplete));
  assert.equal(requests, 2, 'list 不得发送模型请求');
  assert.equal(probes, 0);
  let invalidProvider;
  try { await promisify(execFile)(binary, ['provider', 'test', 'missing-provider'], { cwd: fixture, env, windowsHide: true, timeout: 15000 }); }
  catch (error) { invalidProvider = error; }
  assert.equal(invalidProvider?.code, 2);
  assert.equal(probes, 0, '未知供应商不得发请求');
  probeMode = 'success';
  const tested = await promisify(execFile)(binary, ['provider', 'test', 'qwen'], { cwd: fixture, env, windowsHide: true, timeout: 40000 });
  assert.equal(JSON.parse(tested.stdout).exitCode, 0);
  assert.equal(JSON.parse(tested.stdout).requests, 1);
  assert.equal(probes, 1);
  probeMode = 'failure';
  let failed;
  try { await promisify(execFile)(binary, ['provider', 'test', 'qwen'], { cwd: fixture, env, windowsHide: true, timeout: 40000 }); }
  catch (error) { failed = error; }
  assert.equal(failed?.code, 4);
  assert.equal(JSON.parse(failed.stdout).requests, 1);
  assert.equal(probes, 2, '失败探测不应重试');
  assert.ok(!failed.stdout.includes('fixture-sensitive-upstream-error'));
  for (const output of [listed, tested, failed]) {
    assert.ok(!output.stdout.includes('fixture-only-not-a-secret') && !output.stderr.includes('fixture-only-not-a-secret'));
  }
  if (serverError) throw serverError;
  await writeFile(join(fixture, 'provider-tests.json'), JSON.stringify({ list: JSON.parse(listed.stdout), success: JSON.parse(tested.stdout), failure: JSON.parse(failed.stdout) }, null, 2));
  console.log(JSON.stringify({ status: 'passed', requests, probes, fixture, binary,
    scope: '独立调试 EXE、本地固定响应 HTTP、实际只读工具、最终事件、会话保存、供应商列表及成功/失败单次探测；非真实供应商及跨机验收' }, null, 2));
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
