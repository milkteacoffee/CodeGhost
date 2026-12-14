import assert from 'node:assert/strict';
import { readFixtureSessions } from './native-fixture-history.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCaseResult, buildSuiteEnvironment, containedPath, fixtureProviderIds,
  parseSuiteOptions, runCaptured, validateSuiteReport } from './native-cli-acceptance.mjs';
import { seedCliFixture, startCliFixture } from './native-cli-fixture.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const options = parseSuiteOptions(process.argv.slice(2), repository);
assert.equal(process.platform, 'win32', '当前整项CLI验收面向Windows');
const binary = await realpath(options.binary);
assert.ok(!containedPath(join(repository, 'release'), binary), '禁止通过链接读取正式发布包');
assert.ok((await stat(binary)).isFile());
const sha256 = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const actualSha256 = await sha256(binary);
assert.equal(actualSha256, options.sha256, '候选SHA-256不匹配，未执行EXE');
const localRoot = await realpath(join(repository, '.dgb-local'));
await mkdir(dirname(options.report), { recursive: true });
assert.ok(containedPath(localRoot, await realpath(dirname(options.report)))
  || localRoot === await realpath(dirname(options.report)), '证据父目录越界');
await mkdir(options.report);
const git = await realpath(options.git);
const workspace = join(options.report, 'workspace');
await mkdir(workspace);
const providerSource = await readFile(join(repository, 'app/src/data/providers.ts'), 'utf8');
const environment = buildSuiteEnvironment(process.env, options.report, fixtureProviderIds(providerSource));
const marker = 'SYNTHETIC_FILE_' + randomUUID();
const fixture = await startCliFixture(marker);
const state = await seedCliFixture(environment, options.identifier, fixture.baseUrl);
const report = { version: 1, expectedSha256: options.sha256, actualSha256, binary, identifier: options.identifier,
  startedAt: new Date().toISOString(), cases: [], realProviderAccepted: false, desktopAccepted: false,
  crossMachineAccepted: false, releaseAccepted: false,
  boundary: '源码debug/获准显式候选的本机真实进程；HTTP模型、输入和项目为合成。不是公网Provider、桌面、跨机或体积验收。' };
let caseNumber = 0;

async function runCase(id, commands, verify) {
  const log = [];
  const invoke = async (args, code, overrides = {}) => {
    const result = await runCaptured(binary, args, { cwd: workspace, env: environment, ...overrides });
    log.push({ args, ...result });
    assertCaseResult(result, code);
    fixture.assertHealthy();
    return result;
  };
  let record;
  try {
    const exitCodes = await verify(invoke);
    record = { id, commands, success: true, exitCodes: exitCodes ?? [] };
  } catch (error) {
    record = { id, commands, success: false, error: String(error.message), exitCodes: [] };
  }
  const filename = String(++caseNumber).padStart(2, '0') + '-' + id + '.json';
  await writeFile(join(options.report, filename), JSON.stringify({ ...record, processLog: log }, null, 2));
  report.cases.push({ ...record, evidence: filename });
  console.log(JSON.stringify(record));
}

const json = result => JSON.parse(result.stdout);
const prompt = model => ['run', '-p', '请只读查看sample.txt并解释，不修改任何文件', '-m', model, '-o', 'json'];

try {
  await writeFile(join(workspace, 'sample.txt'), marker);
  await writeFile(join(workspace, 'main.rs'), 'pub fn pelican_cli_acceptance() {}\n');
  await writeFile(join(options.report, 'identity.json'), JSON.stringify({ ...report, cases: undefined,
    sourceHead: await runCaptured(git, ['rev-parse', 'HEAD'], { cwd: repository, env: environment }),
    binaryBytes: (await stat(binary)).size }, null, 2));
  await runCase('argument-safety', [], async invoke => {
    for (const args of [['run', '-p', '任务', '-w', ''], ['run', '-p', '任务', '-m', ''],
      ['run', '-p', '任务', '-x'], ['run', '-p', '任务', '--allow-write', '--allow-write'],
      ['run', '-p', '任务', '-w', '--help'], ['run', '-p', '任务', '-api-key=fixture-private']]) {
      const result = await invoke(args, 2);
      assert.ok(!result.stdout.includes('fixture-private') && !result.stderr.includes('fixture-private'));
    }
    return [2];
  });
  await runCase('run-stream-and-file', ['run'], async invoke => {
    const args = prompt('cli-read');
    args[args.length - 1] = 'stream-json';
    const result = await invoke(args, 0);
    const events = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.equal(events.at(-1).type, 'result');
    assert.equal(events.filter(event => event.type === 'result').length, 1);
    assert.equal(events.at(-1).exitCode, 0);
    assert.ok(result.stdout.includes('NATIVE_READ_OK'));
    assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), marker);
    return [0];
  });
  await runCase('legacy-and-literal', ['run'], async invoke => {
    assert.equal(json(await invoke(['-p', '请解释旧版简写入口，不修改文件', '-o', 'json'], 0)).exitCode, 0);
    assert.equal(json(await invoke(['run', '-o', 'json', '--', '请解释', '-flag-like-task'], 0)).exitCode, 0);
    return [0];
  });
  await runCase('incomplete-exit', ['run'], async invoke => {
    const result = json(await invoke([...prompt('cli-incomplete'), '--max-rounds', '1'], 1));
    assert.equal(result.success, false);
    assert.equal(result.exitCode, 1);
    return [1];
  });
  await runCase('provider-failure-exit', ['run'], async invoke => {
    const result = await invoke(prompt('cli-failure'), 4);
    assert.equal(json(result).exitCode, 4);
    assert.ok(!result.stdout.includes('fixture-upstream-sensitive') && !result.stderr.includes('fixture-upstream-sensitive'));
    const saved = JSON.stringify(await readFixtureSessions(state.data));
    assert.ok(!saved.includes('fixture-upstream-sensitive'));
    return [4];
  });
  await runCase('configuration-missing-exit', ['config', 'run'], async invoke => {
    await state.save('codeghost.prefs.v1', {});
    try {
      assert.equal(json(await invoke(['run', '-p', '无配置不得请求', '-o', 'json'], 3)).exitCode, 3);
    } finally { await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-success' }); }
    return [3];
  });
  await runCase('configuration-roundtrip', ['config'], async invoke => {
    await invoke(['config', 'set', 'themeMode', 'light'], 0);
    assert.equal(json(await invoke(['config', 'get', 'themeMode'], 0)).value, 'light');
    await invoke(['config', 'set', 'apiKey', 'not-a-secret'], 2);
    return [0, 2];
  });
  await runCase('internal-storage-error', ['config'], async invoke => {
    const file = join(state.data, 'codeghost__prefs__v1.json');
    const original = await readFile(file);
    await writeFile(file, '{invalid-fixture-private');
    try {
      const result = await invoke(['config', 'get', 'themeMode'], 6);
      assert.ok(!result.stdout.includes('invalid-fixture-private'));
    } finally { await writeFile(file, original); }
    return [6];
  });
  await runCase('index-and-search', ['index', 'search'], async invoke => {
    const indexed = json(await invoke(['index', '--refresh'], 0));
    assert.ok(indexed.data.files >= 1);
    const found = await invoke(['search', 'pelican_cli_acceptance', '--symbols'], 0);
    assert.ok(found.stdout.includes('pelican_cli_acceptance'));
    return [0];
  });
  await runCase('checkpoint-roundtrip', ['checkpoint'], async invoke => {
    await invoke(['checkpoint', '--workspace', workspace, '--allow-write'], 0,
      { input: JSON.stringify({ operation: 'create', run_id: 'suite-checkpoint', paths: ['sample.txt'] }) });
    await writeFile(join(workspace, 'sample.txt'), 'modified');
    assert.ok((await invoke(['checkpoint', 'list'], 0)).stdout.includes('suite-checkpoint'));
    await invoke(['checkpoint', 'restore', 'suite-checkpoint'], 2);
    assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), 'modified');
    await invoke(['checkpoint', 'restore', 'suite-checkpoint', '--allow-write'], 0);
    assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), marker);
    return [0, 2];
  });
  await runCase('doctor-and-usage', ['doctor', 'usage'], async invoke => {
    const before = fixture.requests.length;
    assert.equal(json(await invoke(['doctor'], 0)).data.networkRequests, 0);
    await invoke(['usage', '--format', 'json'], 0);
    assert.equal(fixture.requests.length, before);
    return [0];
  });
  await runCase('provider-list-and-test', ['provider'], async invoke => {
    const before = fixture.requests.length;
    assert.ok(json(await invoke(['provider', 'list'], 0)).providers.some(provider => provider.id === 'qwen'));
    assert.equal(fixture.requests.length, before);
    await invoke(['provider', 'test', 'qwen'], 0);
    assert.equal(fixture.requests.length, before + 1);
    return [0];
  });
  await runCase('mcp-safe-boundary', ['mcp'], async invoke => {
    assert.deepEqual(json(await invoke(['mcp', 'list'], 0)).servers, []);
    await invoke(['mcp', 'call', 'missing', 'tool'], 2);
    await invoke(['mcp', 'call', 'missing', 'tool', '--allow-write'], 3);
    return [0, 2, 3];
  });
  await runCase('readonly-rejects-write', ['run'], async invoke => {
    await invoke([...prompt('cli-write'), '--max-rounds', '2'], 1);
    for (const name of ['approved-one.txt', 'approved-two.txt']) {
      await assert.rejects(access(join(workspace, name)), '默认只读模式不得写入文件');
    }
    return [1];
  });
  await runCase('independent-review', ['review'], async invoke => {
    const gitEnvironment = { ...environment, PATH: dirname(git) };
    for (const name of ['node.exe', 'node']) {
      await assert.rejects(access(join(dirname(git), name)), 'Git专用PATH不得包含Node');
    }
    for (const args of [['init'], ['add', 'sample.txt', 'main.rs'],
      ['-c', 'user.name=CLI Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-m', 'fixture']]) {
      const result = await runCaptured(git, args, { cwd: workspace, env: gitEnvironment });
      assert.equal(result.code, 0, result.stderr);
    }
    await writeFile(join(workspace, 'main.rs'), 'pub fn pelican_cli_acceptance() { let count = 2; }\n');
    await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-review' });
    try {
      const result = json(await invoke(['review'], 0, { env: gitEnvironment }));
      assert.equal(result.success, true);
      assert.equal(result.report.incomplete, undefined);
      assert.ok(result.report.files.includes('main.rs'));
    } finally { await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-success' }); }
    return [0];
  });
  await runCase('chat-shared-history', ['chat'], async invoke => {
    const result = await invoke(['chat'], 0, { input: '/help\n合成终端会话\n/exit\n' });
    assert.ok(result.stdout.includes('/compact') && result.stdout.includes('NATIVE_SUCCESS_OK'));
    const saved = await readFixtureSessions(state.data);
    const session = saved.work.find(item => item.messages.some(m => m.t === 'user' && m.text === '合成终端会话'));
    assert.ok(session?.id, 'CLI未保存共享会话');
    await invoke(['chat', '--session', session.id], 0, { input: '合成恢复会话\n/exit\n' });
    const resumed = await readFixtureSessions(state.data);
    const same = resumed.work.find(item => item.id === session.id);
    assert.deepEqual(same.messages.filter(m => m.t === 'user').map(m => m.text), ['合成终端会话', '合成恢复会话']);
    return [0];
  });
  for (const decision of ['n', 'y', 'a']) {
    await runCase('chat-approval-' + decision, ['chat'], async invoke => {
      for (const name of ['approval-one.txt', 'approval-two.txt']) {
        await writeFile(join(workspace, name), marker);
      }
      await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-approval' });
      try {
        const answers = decision === 'a' ? 'a\nn\n' : decision === 'n' ? 'invalid\nn\n' : 'y\ny\n';
        const result = await invoke(['chat', '--allow-write'], 0,
          { input: '删除两个审批夹具文件\n' + answers + '/exit\n' });
        assert.ok(!result.stdout.includes('a 本轮全部允许'));
        assert.equal(result.stdout.split('[y 允许 / n 拒绝] > ').length - 1, 2);
        if (decision !== 'y') {
          assert.ok(result.stdout.includes('请输入 y/n。此操作需要单独确认。'));
          assert.ok(result.stdout.includes('已停止本轮执行'));
          assert.ok(!result.stdout.includes('approval-two.txt'));
          assert.ok(!result.stdout.includes('工具 delete_file：成功'));
          assert.equal(await readFile(join(workspace, 'approval-one.txt'), 'utf8'), marker);
          assert.equal(await readFile(join(workspace, 'approval-two.txt'), 'utf8'), marker);
        } else {
          await assert.rejects(access(join(workspace, 'approval-one.txt')));
          await assert.rejects(access(join(workspace, 'approval-two.txt')));
        }
      } finally { await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-success' }); }
      return [0];
    });
  }
  await runCase('chat-ordinary-approve-all', ['chat'], async invoke => {
    await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-write' });
    try {
      const result = await invoke(['chat', '--allow-write'], 0,
        { input: '在测试项目中写入两个文件\n a\n/exit\n' });
      assert.equal(result.stdout.split('[y 允许 / n 拒绝 / a 本轮全部允许] > ').length - 1, 1);
      for (const name of ['approved-one.txt', 'approved-two.txt']) {
        assert.equal(await readFile(join(workspace, name), 'utf8'), marker);
      }
    } finally { await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-success' }); }
    return [0];
  });
  for (const scenario of ['run', 'chat', 'break']) {
    await runCase('os-interrupt-' + scenario, [scenario === 'chat' ? 'chat' : 'run'], async () => {
      const result = await runCaptured(process.execPath, [join(repository, 'tools/verify-native-interrupt.mjs'),
        '--binary', binary, '--sha256', actualSha256, '--identifier', options.identifier,
        '--report', join(options.report, 'interrupt-' + scenario), '--scenario', scenario],
      { cwd: repository, env: environment, timeoutMs: 100_000 });
      await writeFile(join(options.report, 'interrupt-' + scenario + '-driver.json'), JSON.stringify(result, null, 2));
      assert.equal(result.forcedStop, false);
      assert.equal(result.code, 0, result.stderr || result.stdout);
      const receipt = JSON.parse(await readFile(join(options.report, 'interrupt-' + scenario, 'result.json'), 'utf8'));
      assert.equal(receipt.success, true);
      return [5];
    });
  }
  await runCase('chat-provider-failure-privacy', ['chat'], async invoke => {
    await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-failure' });
    try {
      const result = await invoke(['chat'], 0, { input: '请只读解释连接失败，不修改文件\n/exit\n' });
      assert.ok(result.stdout.includes('正文已省略'));
      assert.ok(!result.stdout.includes('fixture-upstream-sensitive') && !result.stderr.includes('fixture-upstream-sensitive'));
      const saved = JSON.stringify(await readFixtureSessions(state.data));
      assert.ok(!saved.includes('fixture-upstream-sensitive'));
    } finally { await state.save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-success' }); }
    return [0];
  });
  fixture.assertHealthy();
} catch (error) {
  report.cases.push({ id: 'suite-infrastructure', success: false, error: String(error.message) });
} finally {
  await fixture.close();
  report.requests = fixture.requests;
  report.binaryUnchanged = (await sha256(binary)) === actualSha256;
  report.finishedAt = new Date().toISOString();
  try { Object.assign(report, validateSuiteReport(report)); }
  catch (error) { report.success = false; report.validationError = String(error.message); }
  await writeFile(join(options.report, 'report.json'), JSON.stringify(report, null, 2));
  if (!report.success) { process.exitCode = 1; }
}
console.log(JSON.stringify({ success: report.success, report: join(options.report, 'report.json'),
  cases: report.cases.length, failures: report.cases.filter(item => !item.success).map(item => item.id) }));
