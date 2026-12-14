// 实际 EXE + 本地 HTTP 模型夹具；不访问公网，不作为付费供应商验收。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const binary = resolve(process.argv[2] || 'app/src-tauri/target/debug/codeghost.exe');
const fixture = await mkdtemp(join(tmpdir(), 'codeghost-native-batch-'));
let requests = 0, failure, child, received = false;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, 'Bearer fixture-only');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests++;
    assert.ok(requests <= 2, '不能意外重试或循环');
    if (requests === 2) {
      received = body.messages.some(message => message.role === 'tool' && String(message.content).includes('committed'));
      assert.equal(received, true);
      assert.equal(await readFile(join(fixture, 'a.txt'), 'utf8'), '新甲');
      assert.equal(await readFile(join(fixture, 'b.txt'), 'utf8'), '新乙');
    }
    const delta = requests === 1 ? { tool_calls: [{ index: 0, id: 'batch', type: 'function', function: {
      name: 'batch_replace', arguments: JSON.stringify({ label: '两文件实际进程验证', edits: [
        { path: 'a.txt', old_text: '原甲', new_text: '新甲' }, { path: 'b.txt', old_text: '原乙', new_text: '新乙' },
      ] }),
    } }] } : { content: '已完成文件替换，未执行项目测试。' };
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
  await writeFile(join(fixture, 'a.txt'), '原甲'); await writeFile(join(fixture, 'b.txt'), '原乙');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(PATH|LOCALAPPDATA|CODEGHOST_API_KEY_.*)$/i.test(key)) delete env[key];
  Object.assign(env, { PATH: '', LOCALAPPDATA: fixture, CODEGHOST_HOME: fixture, CODEGHOST_NODE: join(fixture, 'absent.exe'), CODEGHOST_API_KEY_QWEN: 'fixture-only' });
  child = spawn(binary, ['run', '-w', fixture, '--allow-write', '-p', '批量替换两个文本文件', '-o', 'json'], { env, cwd: fixture, windowsHide: true, stdio: 'pipe' });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8'); child.stdout.on('data', text => { stdout += text; });
  child.stderr.setEncoding('utf8'); child.stderr.on('data', text => { stderr += text; });
  child.stdin.end();
  let timer;
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  const code = await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('批次验证超时')), 25000); })]).finally(() => clearTimeout(timer));
  await writeFile(join(fixture, 'attempt.json'), JSON.stringify({ code, requests, received, stdout, stderr }, null, 2));
  if (failure) throw failure;
  assert.ok(code === 0 || code === 1, stdout + stderr); // 未执行项目验证时允许任务如实报告未完成。
  assert.equal(requests, 2); assert.equal(received, true);
  assert.equal(await readFile(join(fixture, 'a.txt'), 'utf8'), '新甲');
  assert.equal(await readFile(join(fixture, 'b.txt'), 'utf8'), '新乙');
  await writeFile(join(fixture, 'report.json'), JSON.stringify({ passed: true, boundary: '仅验证事务执行和工具结果回灌，不证明项目验收成功', code, requests, received, stdout, stderr }, null, 2));
  console.log('PASS 实际 EXE 批量替换：' + fixture);
} finally { if (child && child.exitCode === null) child.kill(); server.closeAllConnections(); server.close(); }
