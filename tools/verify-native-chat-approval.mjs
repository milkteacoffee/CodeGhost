// 实际 EXE 的 stdin 审批路径；HTTP 为显式本地夹具，只操作随机临时目录。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const binary = resolve(process.argv[2] || 'app/src-tauri/target/debug/codeghost.exe');
for (const answer of ['n', 'y', 'a']) {
  const fixture = await mkdtemp(join(tmpdir(), 'codeghost-chat-approval-'));
  let requests = 0, failure, child;
  const paths = answer === 'a' ? ['first.txt', 'second.txt'] : ['first.txt'];
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer fixture-only');
      let raw = ''; for await (const chunk of req) raw += chunk;
      JSON.parse(raw); requests++;
      assert.ok(requests <= 3, '意外循环或重试');
      const delta = requests === 1 ? { tool_calls: paths.map((path, index) => ({ index, id: 'delete-' + index, type: 'function', function: { name: 'delete_file', arguments: JSON.stringify({ path }) } })) } : { content: '本地审批测试结束；没有运行项目测试。' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: requests === 1 ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    } catch (error) { failure = error; res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const data = join(fixture, 'com.codeghost.dev', 'persistent-kv'); await mkdir(data, { recursive: true });
    const save = (key, value) => writeFile(join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
    await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen-plus' });
    await save('codeghost.provider-config.v1', { providers: { qwen: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, protocol: 'openai', models: ['qwen-plus'] } } });
    for (const path of paths) await writeFile(join(fixture, path), '唯一隔离测试文件');
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^(PATH|LOCALAPPDATA|CODEGHOST_API_KEY_.*)$/i.test(key)) delete env[key];
    Object.assign(env, { PATH: '', LOCALAPPDATA: fixture, CODEGHOST_HOME: fixture, CODEGHOST_NODE: join(fixture, 'absent.exe'), CODEGHOST_API_KEY_QWEN: 'fixture-only' });
    child = spawn(binary, ['chat', '-w', fixture, '--allow-write'], { env, cwd: fixture, windowsHide: true, stdio: 'pipe' });
    let stdout = '', stderr = '', sent = false;
    child.stdout.setEncoding('utf8'); child.stdout.on('data', text => {
      stdout += text;
      // 等显示审批后才发送答案，避免仅测试预先填充的输入。
      if (!sent && stdout.includes('[y 允许 / n 拒绝] >')) {
        sent = true; child.stdin.end((answer === 'a' ? 'a\nn' : answer) + '\n/exit\n');
      }
    });
    child.stderr.setEncoding('utf8'); child.stderr.on('data', data => { stderr += data; });
    const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    child.stdin.write('删除指定隔离测试文件\n');
    let timer;
    const code = await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('审批超时：' + stdout + stderr)), 25000); })]).finally(() => clearTimeout(timer));
    if (failure) throw failure;
    await writeFile(join(fixture, 'attempt.json'), JSON.stringify({ answer, code, requests, stdout, stderr }, null, 2));
    console.log('审批尝试证据：' + fixture);
    assert.equal(code, 0, stdout + stderr); assert.equal(sent, true);
    assert.ok(!stdout.includes('a 本轮全部允许'));
    assert.equal(stdout.split('[y 允许 / n 拒绝] >').length - 1, answer === 'a' ? 2 : 1, stdout);
    if (answer === 'a') assert.ok(stdout.includes('此操作需要单独确认'));
    for (const path of paths) {
      if (answer !== 'y') assert.equal(await readFile(join(fixture, path), 'utf8'), '唯一隔离测试文件');
      else await assert.rejects(stat(join(fixture, path)), { code: 'ENOENT' });
    }
    assert.equal(requests, answer === 'y' ? 2 : 1, stdout);
    await writeFile(join(fixture, 'report.json'), JSON.stringify({ passed: true, answer, requests, stdout, stderr }, null, 2));
    console.log(`PASS 实际 EXE 审批 ${answer}：${fixture}`);
  } finally { if (child && child.exitCode === null) child.kill(); server.closeAllConnections(); server.close(); }
}
