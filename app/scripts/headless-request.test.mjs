import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readHeadlessRequest, MAX_HEADLESS_REQUEST_BYTES } from './headless-request.mjs';
const launcher = fileURLToPath(new URL('./headless-run.mjs', import.meta.url));
const stream = (...chunks) => Readable.from(chunks);

test('UTF-8多字节跨chunk精确保留长JSON，命令行参数没有载荷', async () => {
  const raw = JSON.stringify({ prompt: '中文😀'.repeat(40000), workspace: 'D:/fixture', allowWrite: false });
  const bytes = Buffer.from(raw + '\n');
  assert.ok(raw.length > 32767);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 137) chunks.push(bytes.subarray(i, i + 137));
  assert.equal(await readHeadlessRequest({ args: [], input: stream(...chunks) }), raw);
});
test('1MiB按UTF8字节限制，精确边界通过，多一字节拒绝且停止读取', async () => {
  assert.equal((await readHeadlessRequest({ args: [], input: stream(Buffer.alloc(MAX_HEADLESS_REQUEST_BYTES, 120)) })).length, MAX_HEADLESS_REQUEST_BYTES);
  let readAfterOverflow = false; let closed = false;
  async function* chunks() {
    try { yield Buffer.alloc(MAX_HEADLESS_REQUEST_BYTES, 120); yield Buffer.from('x'); readAfterOverflow = true; yield Buffer.from('late'); }
    finally { closed = true; }
  }
  // Raw iterator avoids Readable's independent prefetch; rejection must close this source.
  await assert.rejects(readHeadlessRequest({ args: [], input: chunks() }), /1 MiB/);
  assert.equal(readAfterOverflow, false);
  assert.equal(closed, true);
  await assert.rejects(readHeadlessRequest({ args: ['--request', '中'.repeat(400000)], input: stream() }), /1 MiB/);
});
test('非法或截断UTF8拒绝，不以替换字符静默修改请求；合法BOM和空输入兼容', async () => {
  for (const bytes of [[0xff], [0xe4, 0xb8], [0xc0, 0xaf]]) {
    await assert.rejects(readHeadlessRequest({ args: [], input: stream(Buffer.from(bytes)) }), /UTF-8/);
  }
  assert.equal(await readHeadlessRequest({ args: [], input: stream(Buffer.from('\uFEFF {"x":1}\n')) }), '{"x":1}');
  assert.equal(await readHeadlessRequest({ args: [], input: stream() }), null);
  assert.equal(await readHeadlessRequest({ args: [], input: { isTTY: true } }), null);
});
test('直接--request兼容但不读stdin，缺失/重复参数明确拒绝', async () => {
  const input = { [Symbol.asyncIterator]() { throw new Error('stdin should not be read'); } };
  assert.equal(await readHeadlessRequest({ args: ['--request', ' {"x":1} '], input }), '{"x":1}');
  for (const args of [['--request'], ['--request', ' '], ['--request', '--invalid'], ['--request', '{}', '--request', '{}']]) {
    await assert.rejects(readHeadlessRequest({ args, input }), /--request/);
  }
});
test('stdin读取异常保留失败，不能回传已收到的部分请求', async () => {
  const input = Readable.from((async function* () { yield Buffer.from('{"prompt":'); throw new Error('injected pipe read failure'); })());
  await assert.rejects(readHeadlessRequest({ args: [], input }), /injected pipe read failure/);
});
function cli(bytes, args = []) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }; delete env.CODEGHOST_API_KEY;
    const child = spawn(process.execPath, [launcher, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('launcher timeout')); }, 30000);
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.stdin.on('error', () => {}); child.stdin.end(bytes);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}
test('真实Node启动器接受超Windows argv长度请求并在模型前明确返回配置错误', async () => {
  const prompt = 'PRIVATE-FIXTURE-'.repeat(5000) + '中文😀';
  const raw = JSON.stringify({ prompt, workspace: 'D:/fixture', outputFormat: 'json', allowWrite: false });
  const result = await cli(Buffer.from(raw));
  assert.equal(result.code, 2);
  assert.match(result.stderr, /未找到 API Key/);
  assert.doesNotMatch(result.stderr, /PRIVATE-FIXTURE/);
  assert.equal(result.stdout, '');
});
test('真实Node启动器拒绝非法UTF8、超限和缺参数，不进入模型且不回显任务正文', async () => {
  for (const [bytes, args, pattern] of [[Buffer.from([0xff]), [], /UTF-8/],
    [Buffer.alloc(MAX_HEADLESS_REQUEST_BYTES + 1, 120), [], /1 MiB/], [Buffer.from('{}'), ['--request'], /--request/]]) {
    const result = await cli(bytes, args);
    assert.equal(result.code, 2);
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stderr, /未找到 API Key/);
    assert.equal(result.stdout, '');
  }
});
