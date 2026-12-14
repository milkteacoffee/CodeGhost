import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCaseResult, buildSuiteEnvironment, CLI_COMMANDS, containedPath, FIXTURE_KEY,
  fixtureProviderIds, parseSuiteOptions, runCaptured, validateSuiteReport } from './native-cli-acceptance.mjs';
import { seedCliFixture, startCliFixture } from './native-cli-fixture.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const root = resolve(repository);
const hash = 'a'.repeat(64);
const args = () => ['--binary', join(root, 'app/src-tauri/target/debug/codeghost.exe'), '--sha256', hash,
  '--identifier', 'com.codeghost.dev', '--report', join(root, '.dgb-local/cli-unit-report'),
  '--git', join(root, 'fixture-git.exe')];
const environment = () => ({ SystemRoot: process.env.SystemRoot || root });
const validResult = () => ({ code: 0, signal: null, forcedStop: false, stdout: 'OK', stderr: '' });
const validReport = () => ({ actualSha256: hash, expectedSha256: hash, binaryUnchanged: true,
  cases: [{ id: 'all', commands: CLI_COMMANDS, exitCodes: [0, 1, 2, 3, 4, 5, 6], success: true }],
  realProviderAccepted: false, desktopAccepted: false, crossMachineAccepted: false, releaseAccepted: false });

test('显式候选/散列/应用标识与本地证据路径有效', () => {
  const options = parseSuiteOptions(args(), root);
  assert.equal(options.sha256, hash);
  assert.equal(options.identifier, 'com.codeghost.dev');
  assert.equal(containedPath(root, root), false);
  assert.equal(containedPath(root, join(root, '..', 'outside')), false);
});

test('拒绝省略、重复、未知、相对和越界参数及正式包', () => {
  assert.throws(() => parseSuiteOptions([], root));
  const scenarios = [
    [0, '--unknown'], [8, '--binary'], [1, 'relative.exe'], [1, join(root, 'release/CodeGhost.exe')],
    [3, 'bad-hash'], [5, 'unknown'], [7, join(root, 'outside')], [9, 'relative-git'],
    [7, join(root, '.dgb-local/../outside')], [1, 'unsafe"path'], [1, ''],
  ];
  for (const [index, value] of scenarios) {
    const input = args(); input[index] = value;
    assert.throws(() => parseSuiteOptions(input, root), String(value));
  }
});

test('只继承系统根目录，覆盖注册表中的全部合成凭据', async () => {
  const source = await readFile(join(root, 'app/src/data/providers.ts'), 'utf8');
  const providers = fixtureProviderIds(source);
  const isolated = buildSuiteEnvironment({ ...environment(), PATH: 'real-node', codeghost_api_key_qwen: 'private',
    HTTPS_PROXY: 'private', TOKEN: 'private', VITE_SECRET: 'private', APPDATA: 'private' }, root, providers);
  assert.equal(isolated.PATH, '');
  assert.equal(isolated.CODEGHOST_API_KEY_QWEN, FIXTURE_KEY);
  assert.equal(isolated.CODEGHOST_NODE, join(root, 'missing-node.exe'));
  assert.equal(JSON.stringify(isolated).includes('private'), false);
  for (const provider of providers) {
    assert.equal(isolated['CODEGHOST_API_KEY_' + provider.replaceAll('-', '_').toUpperCase()], FIXTURE_KEY);
  }
  assert.throws(() => fixtureProviderIds('bad format'));
  assert.throws(() => fixtureProviderIds(source + source));
  assert.throws(() => buildSuiteEnvironment({}, root, providers));
  assert.throws(() => buildSuiteEnvironment(environment(), 'relative', providers));
  assert.throws(() => buildSuiteEnvironment(environment(), root, ['../id']));
});

test('强制停止、异常信号、错码与凭据泄漏均不能通过', () => {
  assertCaseResult(validResult(), 0);
  for (const change of [{ forcedStop: true }, { signal: 'SIGTERM' }, { code: 6 },
    { stdout: FIXTURE_KEY }, { stderr: FIXTURE_KEY }]) {
    assert.throws(() => assertCaseResult({ ...validResult(), ...change }, 0));
  }
});

test('完整报告要求11命令和7退出码，禁止晋级真实验收', () => {
  assert.equal(validateSuiteReport(validReport()).commandCount, 11);
  for (const change of [{ actualSha256: 'bad' }, { expectedSha256: 'b'.repeat(64) }, { binaryUnchanged: false },
    { cases: [] }, { cases: [{ success: false }] },
    { cases: [{ success: true, commands: ['run'], exitCodes: [0] }] },
    { cases: [{ success: true, commands: CLI_COMMANDS, exitCodes: [0] }] },
    { realProviderAccepted: true }, { desktopAccepted: true }, { crossMachineAccepted: true },
    { releaseAccepted: true }]) {
    assert.throws(() => validateSuiteReport({ ...validReport(), ...change }));
  }
});

test('真实子进程捕获UTF-8、stdin、stderr和非零退出码', async () => {
  const result = await runCaptured(process.execPath, ['-e',
    'process.stdin.setEncoding("utf8");process.stdin.on("data",value=>process.stdout.write(value));process.stderr.write("错误输出");process.exitCode=3;'],
  { cwd: root, env: environment(), input: '中文输入\n' });
  assert.equal(result.stdout, '中文输入\n');
  assert.equal(result.stderr, '错误输出');
  assert.equal(result.code, 3);
  assert.equal(result.forcedStop, false);
  assert.ok(result.elapsedMs >= 0);
});

test('子进程启动失败拒绝，超时与输出溢出留存强制停止状态', async () => {
  await assert.rejects(runCaptured(join(root, 'nonexistent-fixture'), [], { cwd: root, env: environment() }));
  const timeout = await runCaptured(process.execPath, ['-e', 'setInterval(()=>{},1000)'],
    { cwd: root, env: environment(), timeoutMs: 200 });
  assert.equal(timeout.forcedStop, true);
  assert.equal(timeout.stopReason, 'timeout');
  const overflow = await runCaptured(process.execPath, ['-e', 'process.stdout.write("x".repeat(5*1024*1024))'],
    { cwd: root, env: environment() });
  assert.equal(overflow.forcedStop, true);
  assert.equal(overflow.stopReason, 'output_limit');
});

test('HTTP夹具执行文件工具断言、失败响应、流式回复并保存隔离配置', async () => {
  const directory = await mkdtemp(join(root, '.dgb-local/cli-fixture-unit-'));
  const isolated = buildSuiteEnvironment(environment(), directory, ['qwen']);
  const fixture = await startCliFixture('file-marker');
  const request = async (model, extra = {}) => {
    const response = await fetch(fixture.baseUrl + '/chat/completions', { method: 'POST',
      headers: { Authorization: 'Bearer ' + FIXTURE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: true, messages: [], ...extra }), signal: AbortSignal.timeout(5000) });
    return { status: response.status, text: await response.text() };
  };
  try {
    const state = await seedCliFixture(isolated, 'com.codeghost.dev', fixture.baseUrl);
    const prefs = JSON.parse(await readFile(join(state.data, 'codeghost__prefs__v1.json'), 'utf8'));
    assert.equal(prefs.model, 'cli-success');
    assert.ok(!(await readFile(join(state.data, 'codeghost__provider-config__v1.json'), 'utf8')).includes(FIXTURE_KEY));
    assert.match((await request('cli-success')).text, /NATIVE_SUCCESS_OK/);
    assert.match((await request('cli-read')).text, /read_file/);
    assert.match((await request('cli-read', { messages: [{ role: 'tool', content: 'file-marker' }] })).text, /NATIVE_READ_OK/);
    assert.match((await request('cli-incomplete')).text, /tool_calls/);
    assert.match((await request('cli-review')).text, /未发现问题/);
    assert.match((await request('cli-write')).text, /approved-two/);
    assert.match((await request('cli-approval')).text, /delete_file/);
    assert.match((await request('cli-write', { messages: [{ role: 'tool', content: 'rejected' }] })).text, /NATIVE_SUCCESS_OK/);
    assert.match((await request('cli-success', { max_tokens: 1 })).text, /OK/);
    assert.equal((await request('cli-failure')).status, 401);
    fixture.assertHealthy();
  } finally { await fixture.close(); }
});

test('HTTP断言失败必须在报告中暴露，不伪造模型成功', async () => {
  const fixture = await startCliFixture('expected-marker');
  try {
    const response = await fetch(fixture.baseUrl + '/chat/completions', { method: 'POST',
      headers: { Authorization: 'Bearer ' + FIXTURE_KEY },
      body: JSON.stringify({ model: 'cli-read', stream: true, messages: [{ role: 'tool', content: 'wrong' }] }),
      signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 500);
    assert.throws(() => fixture.assertHealthy(), /真实文件/);
  } finally { await fixture.close(); }
});
