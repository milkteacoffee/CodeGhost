import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
const exec = promisify(execFile);
const binary = resolve('app/src-tauri/target/debug/codeghost.exe');
const git = process.argv[2];
assert.ok(git, '需要指定 Git 绝对路径');
const fixture = await mkdtemp(join(tmpdir(), 'codeghost-review-'));
const repo = join(fixture, 'repo'); await mkdir(repo);
for (const args of [['init', '--quiet'], ['config', 'core.autocrlf', 'false']]) await exec(git, args, { cwd: repo, windowsHide: true });
const staged = 'staged-' + crypto.randomUUID();
const unstaged = 'unstaged-' + crypto.randomUUID();
await writeFile(join(repo, 'sample.txt'), staged + '\n');
await exec(git, ['add', 'sample.txt'], { cwd: repo, windowsHide: true });
await writeFile(join(repo, 'sample.txt'), unstaged + '\n');
const index = await readFile(join(repo, '.git/index'));
let requests = 0, serverError, emptyReport = false;
const server = createServer(async (request, response) => {
  try {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw); requests++;
    assert.ok(requests <= 3, '意外额外请求');
    assert.equal(body.model, 'qwen-plus');
    assert.equal(request.headers.authorization, 'Bearer review-fixture-key');
    assert.ok(raw.includes(staged), '送审请求必须含真实暂存内容');
    assert.ok(!raw.includes(unstaged), '未暂存内容不得混入送审请求');
    assert.ok(body.tools.every(tool => ['read_file', 'list_directory', 'search_content'].includes(tool.function.name)));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: emptyReport === 'empty' ? '' : emptyReport ? '这是没有审查结论的普通说明。' : '未发现问题' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  } catch (error) { serverError = error; response.writeHead(500); response.end('{}'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  const data = join(fixture, 'com.codeghost.dev', 'persistent-kv'); await mkdir(data, { recursive: true });
  const save = (key, value) => writeFile(join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
  await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen-plus' });
  await save('codeghost.model-routing.v1', { cheapModel: { providerId: 'qwen', model: 'must-not-override-selected' } });
  await save('codeghost.provider-config.v1', { providers: { qwen: { models: ['qwen-plus'], baseUrl: `http://127.0.0.1:${server.address().port}/v1` } } });
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(PATH|LOCALAPPDATA|CODEGHOST_API_KEY_.*)$/i.test(key)) delete env[key];
  Object.assign(env, { PATH: dirname(git), LOCALAPPDATA: fixture, CODEGHOST_HOME: fixture, CODEGHOST_NODE: join(fixture, 'missing.exe'), CODEGHOST_API_KEY_QWEN: 'review-fixture-key' });
  const output = await exec(binary, ['review', '--staged', '-w', repo], { cwd: repo, env, windowsHide: true, timeout: 30000 });
  if (serverError) throw serverError;
  const report = JSON.parse(output.stdout);
  assert.equal(report.exitCode, 0);
  assert.equal(report.report.incomplete, undefined);
  assert.deepEqual(report.report.files, ['sample.txt']);
  assert.equal(report.report.additions, 1);
  assert.equal(requests, 1);
  assert.deepEqual(await readFile(join(repo, '.git/index')), index);
  assert.equal(await readFile(join(repo, 'sample.txt'), 'utf8'), unstaged + '\n');
  assert.ok(!output.stdout.includes('review-fixture-key') && !output.stderr.includes('review-fixture-key'));
  await writeFile(join(fixture, 'report.json'), output.stdout);
  emptyReport = true;
  let failure;
  try { await exec(binary, ['review', '--staged', '-w', repo], { cwd: repo, env, windowsHide: true, timeout: 30000 }); }
  catch (error) { failure = error; }
  assert.equal(failure?.code, 1, '无有效结论的报告必须返回审查未完成');
  assert.ok(JSON.parse(failure.stdout).report.incomplete);
  assert.equal(requests, 2);
  assert.deepEqual(await readFile(join(repo, '.git/index')), index);
  assert.equal(await readFile(join(repo, 'sample.txt'), 'utf8'), unstaged + '\n');
  if (serverError) throw serverError;
  await writeFile(join(fixture, 'incomplete-report.json'), failure.stdout);
  emptyReport = 'empty';
  let emptyFailure;
  try { await exec(binary, ['review', '--staged', '-w', repo], { cwd: repo, env, windowsHide: true, timeout: 30000 }); }
  catch (error) { emptyFailure = error; }
  assert.equal(emptyFailure?.code, 4, '空模型响应属于供应商失败');
  assert.equal(JSON.parse(emptyFailure.stdout).success, false);
  assert.equal(requests, 3);
  if (serverError) throw serverError;
  await writeFile(join(fixture, 'empty-response.json'), emptyFailure.stdout);
  console.log(JSON.stringify({ status: 'passed', fixture, requests, scope: '本地 HTTP 固定响应与真实 Git 暂存区；不代表真实供应商或跨机验收' }));
} finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
