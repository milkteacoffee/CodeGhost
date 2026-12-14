// 实际 Windows EXE + 管道终端 + 本地 HTTP 夹具；不是公网或真实控制台验收。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const fixture = await mkdtemp(join(tmpdir(), 'codeghost-chat-'));
const binary = resolve(process.argv[2] || 'app/src-tauri/target/debug/codeghost.exe');
const compact = process.argv.includes('--compact');
let requests = 0, failure;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, 'Bearer fixture-only');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests++;
    assert.ok(requests <= (compact ? 6 : 2));
    if (requests === 2) {
      assert.ok(body.messages.some(m => String(m.content).includes('第一轮')));
      assert.ok(body.messages.some(m => String(m.content).includes('夹具回复1')));
    }
    if (compact && requests === 5) {
      assert.match(body.messages[0].content, /会话压缩器/);
      assert.match(body.messages[1].content, /保留决策/);
      assert.match(body.messages[1].content, /第一轮/);
    }
    if (compact && requests === 6) {
      assert.ok(body.messages.some(m => String(m.content).includes('压缩后的决策摘要')));
      assert.ok(body.messages.some(m => String(m.content).includes('第四轮')));
      assert.ok(!body.messages.some(m => String(m.content).includes('第一轮')));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const content = compact && requests === 5 ? '压缩后的决策摘要' : `夹具回复${requests}`;
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  } catch (error) { failure = error; res.writeHead(500); res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let child;
try {
  const data = join(fixture, 'com.codeghost.dev', 'persistent-kv');
  await mkdir(data, { recursive: true });
  const save = (key, value) => writeFile(join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
  await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen-plus' });
  await save('codeghost.provider-config.v1', { providers: { qwen: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, protocol: 'openai', models: ['qwen-plus'] } } });
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(PATH|LOCALAPPDATA|CODEGHOST_API_KEY_.*)$/i.test(key)) delete env[key];
  Object.assign(env, { PATH: '', LOCALAPPDATA: fixture, CODEGHOST_HOME: fixture, CODEGHOST_NODE: join(fixture, 'absent.exe'), CODEGHOST_API_KEY_QWEN: 'fixture-only' });
  child = spawn(binary, ['chat', '-w', fixture], { env, cwd: fixture, windowsHide: true, stdio: 'pipe' });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8'); child.stdout.on('data', data => { stdout += data; });
  child.stderr.setEncoding('utf8'); child.stderr.on('data', data => { stderr += data; });
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  child.stdin.end(compact ? '/help\n第一轮\n第二轮\n第三轮\n第四轮\n/compact 保留决策\n压缩后继续\n/exit\n' : '/help\n第一轮\n第二轮\n/exit\n');
  let timer;
  const code = await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('chat 超时')), 20000); })]).finally(() => clearTimeout(timer));
  if (failure) throw failure;
  assert.equal(code, 0, stderr + stdout);
  assert.equal(requests, compact ? 6 : 2, stdout);
  assert.match(stdout, /夹具回复1/); assert.match(stdout, /夹具回复2/); assert.match(stdout, /\/compact/);
  const saved = JSON.parse(await readFile(join(data, 'codeghost__sessions.json'), 'utf8'));
  assert.equal(saved.work.length, 1); assert.equal(saved.work[0].turnCount, compact ? 5 : 2);
  if (compact) {
    assert.match(stdout, /已压缩/);
    assert.match(saved.work[0].messages[0].text, /压缩后的决策摘要/);
    assert.equal(saved.work[0].messages.length, 7);
  }
  await writeFile(join(fixture, 'report.json'), JSON.stringify({ passed: true, requests, sessionId: saved.work[0].id, stdout, stderr }, null, 2));
  console.log(`PASS 原生 chat ${compact ? '压缩及后续历史' : '两轮共享会话、流式文本及命令列表'}：` + fixture);
} finally { if (child && child.exitCode === null) child.kill(); server.closeAllConnections(); server.close(); }
