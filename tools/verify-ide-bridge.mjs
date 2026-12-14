import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSuiteEnvironment, containedPath, FIXTURE_KEY, fixtureProviderIds, runCaptured } from './native-cli-acceptance.mjs';
import { startCliFixture, seedCliFixture } from './native-cli-fixture.mjs';

const repository = resolve(fileURLToPath(new URL('../', import.meta.url)));
const flags = new Map();
for (let index = 2; index < process.argv.length; index += 2) { flags.set(process.argv[index], process.argv[index + 1]); }
assert.ok(flags.get('--binary') && flags.get('--sha256') && flags.get('--out') && flags.get('--git'), '需要 --binary、--sha256、--out、--git');
const git = await realpath(flags.get('--git'));
assert.equal(basename(git).toLowerCase(), 'git.exe', '需要显式指定本地 Git，不继承个人工具路径');
const binary = await realpath(flags.get('--binary'));
assert.ok(!containedPath(join(repository, 'release'), binary), '不得执行正式发布包');
assert.equal(createHash('sha256').update(await readFile(binary)).digest('hex'), flags.get('--sha256'));
const output = resolve(flags.get('--out'));
assert.ok(containedPath(await realpath(join(repository, '.dgb-local')), output), '输出必须位于本仓库 .dgb-local');
await mkdir(output);
const workspace = join(output, 'workspace');
await mkdir(workspace);
await writeFile(join(workspace, 'sample.txt'), 'IDE_NATIVE_FIXTURE');
const providers = fixtureProviderIds(await readFile(join(repository, 'app/src/data/providers.ts'), 'utf8'));
const environment = buildSuiteEnvironment(process.env, output, providers);
const fixture = await startCliFixture('IDE_NATIVE_FIXTURE');
const state = await seedCliFixture(environment, flags.get('--identifier') ?? 'com.codeghost.app', fixture.baseUrl);
const traceDirectory = join(environment.LOCALAPPDATA, flags.get('--identifier') ?? 'com.codeghost.app', 'model-trace');
const traceFiles = async () => (await readdir(traceDirectory)).filter(name => /^trace-[0-9]{13}-[0-9]+-[0-9]{10}[.]json$/.test(name)).sort();
const traceRecords = async names => Promise.all(names.map(async name => JSON.parse(await readFile(join(traceDirectory, name), 'utf8')).event));
await mkdir(join(output, 'profile', 'AppData', 'Local'), { recursive: true });
const report = { binarySha256: flags.get('--sha256'), cases: [], realProvider: 'not_run', ideaUi: 'not_run' };
if (flags.get('--prepare-portable') === 'true') {
  const preparation = await runCaptured(binary, ['--portable-prepare'], {
    cwd: workspace, env: environment, timeoutMs: 60000,
  });
  assert.equal(preparation.code, 0, '隔离便携缓存准备失败');
  const prepared = JSON.parse(preparation.stdout);
  assert.equal(prepared.prepared, true);
  assert.equal(prepared.desktopLaunched, false);
  assert.ok(containedPath(output, await realpath(prepared.directory)), '便携缓存越出隔离测试目录');
  report.portablePreparation = prepared;
}

function invoke(overrides = {}, controls = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const requestId = randomUUID();
    const request = { type: 'run', protocolVersion: 1, requestId, prompt: '请检查 /sample.txt 并解释，不修改文件',
      workspace, allowWrite: false, model: 'cli-success', ...overrides };
    const child = spawn(binary, ['ide', '--stdio'], { cwd: request.workspace, env: controls.environment ?? environment, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const events = [];
    let buffer = '';
    let error;
    let bytes = 0;
    const timeout = setTimeout(() => { error = new Error('原生 IDE 协议运行超过 60 秒'); child.kill(); }, 60000);
    child.on('error', failure => { error = failure; });
    child.stdin.on('error', failure => { error ??= failure; });
    child.stderr.on('data', () => undefined);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      try {
        bytes += Buffer.byteLength(chunk);
        assert.ok(bytes < 4 * 1024 * 1024, '输出总量超过专项上限');
        buffer += chunk;
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          const event = JSON.parse(line); events.push(event);
          if (event.type === 'hello') {
            assert.equal(event.protocolVersion, 1);
            if (request.permissionMode) { assert.ok(event.capabilities.includes('scoped-approval')); }
            child.stdin.write(JSON.stringify(request) + '\n');
          }
          if (event.type === 'approval') {
            if (controls.eofOnApproval) { child.stdin.end(); }
            else { child.stdin.write(JSON.stringify({ type: 'approval', requestId,
              approvalId: event.approvalId, decision: typeof controls.approval === 'function'
                ? controls.approval(event) : controls.approval ?? 'reject' }) + '\n'); }
          }
          if (controls.cancelOnStart && event.type === 'start') {
            child.stdin.write(JSON.stringify({ type: 'cancel', requestId }) + '\n');
          }
        }
      } catch (failure) { error = failure; child.kill(); }
    });
    child.on('close', (code, signal) => {
      clearTimeout(timeout);
      child.stdin.destroy();
      report.lastRun = { code, signal, events };
      if (error) { rejectRun(error); return; }
      try {
        assert.equal(signal, null);
        assert.equal(buffer.trim(), '');
        assert.equal(events.filter(event => event.type === 'result').length, 1);
        assert.equal(events.at(-1).exitCode, code);
        fixture.assertHealthy();
        resolveRun({ code, events, result: events.at(-1) });
      } catch (failure) { rejectRun(failure); }
    });
  });
}

async function check(name, execute) {
  try {
    await execute();
    report.cases.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    report.cases.push({ name, passed: false, error: error.message });
    throw error;
  }
}

let sessionId;
async function inspect(operation, options = {}) {
  const result = await runCaptured(binary, ['ide', 'inspect'], { cwd: workspace, env: environment, timeoutMs: 30000,
    input: JSON.stringify({ protocolVersion: 1, operation, workspace, ...options }) + '\n' });
  assert.equal(result.forcedStop, false);
  assert.equal(result.signal, null);
  const response = JSON.parse(result.stdout);
  assert.equal(response.protocolVersion, 1);
  assert.equal(response.success, result.code === 0);
  assert.ok(!result.stdout.includes(FIXTURE_KEY) && !result.stderr.includes(FIXTURE_KEY));
  return response;
}
try {
  await check('插件显式思考档位通过原生协议进入真实模型请求', async () => {
    const filename = join(state.data, 'codeghost__provider-config__v1.json');
    const original = JSON.parse(await readFile(filename, 'utf8'));
    await state.save('codeghost.provider-config.v1', { ...original, providers: { ...original.providers,
      qwen: { ...original.providers.qwen, modelCapabilities: { 'cli-success': { reasoning: 'openai-xhigh' } } } } });
    try {
      const start = fixture.requests.length;
      for (const [reasoning, effort] of [['超高', 'xhigh'], ['off', 'none']]) {
        const run = await invoke({ model: 'cli-success', reasoning });
        assert.equal(run.code, 0);
        assert.equal(fixture.requests.at(-1).reasoningEffort, effort);
      }
      assert.ok(fixture.requests.length >= start + 2);
    } finally { await state.save('codeghost.provider-config.v1', original); }
  });
  await check('Trace默认关闭不采集模型请求正文', async () => {
    const run = await invoke({ model: 'cli-success', prompt: 'TRACE_DEFAULT_OFF_FIXTURE' });
    assert.equal(run.code, 0);
    assert.equal((await traceFiles()).length, 0);
  });
  await check('正式包原生运行时采集脱敏请求与用量关联，不保存认证凭据', async () => {
    await writeFile(join(traceDirectory, 'policy.json'), JSON.stringify({ mode: 'content', retentionDays: 7 }));
    const run = await invoke({ model: 'cli-success', prompt: 'TRACE_AUTHORIZED_CONTENT_FIXTURE' });
    assert.equal(run.code, 0);
    const records = await traceRecords(await traceFiles());
    const request = records.find(event => event.phase === 'request');
    assert.ok(request);
    assert.equal(request.context.protocol, 'openai');
    assert.equal(request.context.sessionId, run.result.sessionId);
    assert.ok(records.some(event => event.traceId === request.traceId && event.phase === 'result' && event.outcome === 'success'));
    assert.match(JSON.stringify(records), /TRACE_AUTHORIZED_CONTENT_FIXTURE/);
    assert.ok(!JSON.stringify(records).includes(FIXTURE_KEY));
    assert.ok(!Object.hasOwn(request, 'headers'));
    report.modelTrace = { capturedEvents: records.length, phases: [...new Set(records.map(event => event.phase))],
      realProvider: 'not_run', desktopExport: 'not_run' };
  });
  await check('原生重读元数据策略并停止保存正文，关闭后不再新增', async () => {
    const before = await traceFiles();
    await writeFile(join(traceDirectory, 'policy.json'), JSON.stringify({ mode: 'metadata', retentionDays: 7 }));
    assert.equal((await invoke({ model: 'cli-success', prompt: 'TRACE_METADATA_PRIVATE_FIXTURE' })).code, 0);
    const newFiles = (await traceFiles()).filter(name => !before.includes(name));
    const records = await traceRecords(newFiles);
    assert.ok(records.some(event => event.phase === 'request'));
    assert.ok(records.every(event => event.requestBody == null));
    assert.ok(!JSON.stringify(records).includes('TRACE_METADATA_PRIVATE_FIXTURE'));
    await writeFile(join(traceDirectory, 'policy.json'), JSON.stringify({ mode: 'off', retentionDays: 7 }));
    const disabledCount = (await traceFiles()).length;
    assert.equal((await invoke({ model: 'cli-success' })).code, 0);
    assert.equal((await traceFiles()).length, disabledCount);
  });
  await check('真实本地读取与会话持久化', async () => {
    const run = await invoke({ model: 'cli-read' });
    assert.equal(run.code, 0);
    const started = run.events.find(event => event.type === 'activity' && event.tool === 'read_file');
    const finished = run.events.find(event => event.type === 'tool' && event.tool === 'read_file');
    assert.ok(started && finished?.success);
    assert.equal(started.preview, 'sample.txt');
    assert.ok(Number.isSafeInteger(started.stepId));
    assert.equal(finished.stepId, started.stepId);
    assert.ok(run.events.some(event => event.type === 'text' && event.text.includes('NATIVE_READ_OK')));
    sessionId = run.result.sessionId;
    assert.ok(sessionId?.startsWith('headless-'));
    assert.ok(run.events.some(event => event.type === 'session' && event.sessionId === sessionId));
    assert.ok((await readFile(join(state.data, 'codeghost__sessions.json'), 'utf8')).includes(sessionId));
  });
  await check('跨进程续接同一会话', async () => {
    const run = await invoke({ sessionId, prompt: '继续说明上轮读取的文件，不修改' });
    assert.equal(run.code, 0);
    assert.equal(run.result.sessionId, sessionId);
  });
  await check('插件读取项目历史与正文不发送模型请求，不回传隐藏原生状态', async () => {
    const before = fixture.requests.length;
    const list = await inspect('sessions');
    assert.ok(list.data.sessions.some(session => session.id === sessionId));
    const history = await inspect('history', { sessionId });
    assert.equal(history.data.sessionId, sessionId);
    assert.ok(history.data.messages.some(message => message.role === 'user'));
    assert.ok(history.data.messages.some(message => message.role === 'assistant'));
    assert.ok(!JSON.stringify(history).includes('contextMessages'));
    assert.ok(history.data.messages.every(message => !('reasoningReplay' in message)));
    assert.equal(fixture.requests.length, before);
  });
  await check('插件读取已配置模型与当前选择，不探测连接或返回密钥', async () => {
    const before = fixture.requests.length;
    const response = await inspect('models');
    assert.ok(response.success && response.data.models.includes('cli-success'));
    assert.equal(response.data.networkRequests, 0);
    assert.ok(!JSON.stringify(response).includes(fixture.baseUrl));
    assert.equal(fixture.requests.length, before);
  });
  await check('Agent 列表只返回已启用的标识与名称，失效配置在模型调用前拒绝', async () => {
    const before = fixture.requests.length;
    await state.save('codeghost.agent-settings.v1', { customAgents: [
      { id: 'fixture-read', enabled: true, name: '只读分析', instructions: 'IDE_PROFILE_FIXTURE', allowedTools: ['read_file'] },
      { id: 'fixture-disabled', enabled: false, name: '已停用', instructions: 'DISABLED_PROFILE_FIXTURE' },
    ] });
    const profileList = await inspect('agents');
    assert.deepEqual(profileList.data.agents, [{ id: 'fixture-read', name: '只读分析' }]);
    assert.ok(!JSON.stringify(profileList).includes('IDE_PROFILE_FIXTURE'));
    assert.notEqual((await invoke({ agentProfileId: 'fixture-disabled' })).code, 0);
    assert.equal(fixture.requests.length, before);
    const run = await invoke({ model: 'cli-read', agentProfileId: 'fixture-read' });
    assert.equal(run.code, 0);
    assert.ok(run.events.some(event => event.type === 'tool' && event.tool === 'read_file' && event.success));
  });
  await check('插件只读查询拒绝跨项目会话与无效分页', async () => {
    const before = fixture.requests.length;
    const sibling = join(output, 'inspection-other-project'); await mkdir(sibling);
    assert.equal((await inspect('history', { sessionId, workspace: sibling })).success, false);
    assert.equal((await inspect('history', { sessionId, before: 999999 })).success, false);
    assert.equal((await inspect('models', { allowWrite: true })).success, false);
    assert.equal(fixture.requests.length, before);
  });
  await check('历史工具配对400后有界兼容续接并保持新工具原生回传', async () => {
    const before = fixture.requests.length;
    const run = await invoke({ sessionId, model: 'cli-history', prompt: '继续读取并解释已有文件，不修改' });
    assert.equal(run.code, 0);
    assert.equal(run.result.sessionId, sessionId);
    assert.ok(run.events.some(event => event.type === 'text' && event.text.includes('NATIVE_HISTORY_OK')));
    const requests = fixture.requests.slice(before);
    assert.equal(requests.length, 3);
    assert.ok(JSON.stringify(requests[1].messages).includes('IDE_NATIVE_FIXTURE'));
    assert.ok(!requests[1].messages.some(message => message.tool_call_id === 'fixture-read_file-0'));
    assert.ok(requests[2].messages.some(message => message.tool_call_id === 'history-current-read'));
    assert.equal(run.events.filter(event => event.type === 'tool' && event.tool === 'read_file').length, 1);
  });
  await check('拒绝跨项目复用会话', async () => {
    const another = join(output, 'another-project'); await mkdir(another);
    const before = fixture.requests.length;
    const run = await invoke({ sessionId, workspace: another });
    assert.equal(run.code, 2);
    assert.equal(fixture.requests.length, before);
  });
  await check('默认只读不能被模型升级为写权限', async () => {
    const run = await invoke({ model: 'cli-write' });
    assert.ok(run.result);
    await assert.rejects(readFile(join(workspace, 'approved-one.txt')), /ENOENT/);
  });
  await check('明确授权后写入并反馈真实工具结果', async () => {
    const run = await invoke({ model: 'cli-write', allowWrite: true, prompt: '创建两个合成文本文件' });
    assert.equal(run.code, 1, '合成项目没有独立验证命令，不应冒充验证完成');
    assert.equal(run.result.success, false);
    assert.ok(run.events.some(event => event.type === 'tool' && event.tool === 'write_file' && event.success));
    assert.equal(await readFile(join(workspace, 'approved-one.txt'), 'utf8'), 'IDE_NATIVE_FIXTURE');
    assert.ok(run.events.some(event => event.type === 'error' && event.message.includes('不可自动撤销')),
      '无 Git 环境不能伪造检查点或回滚能力');
    assert.ok(!run.events.some(event => event.kind === 'file-stats'), '没有检查点不能伪造文件增删统计');
  });
  await check('Git 项目检查点通过原生只读桥反馈真实文件增删统计', async () => {
    const project = join(output, 'changes-project');
    const template = join(output, 'git-template');
    const config = join(output, 'git-config.empty');
    await mkdir(project); await mkdir(template); await writeFile(config, '');
    await writeFile(join(project, 'approved-one.txt'), 'CHECKPOINT_OLD_CONTENT');
    const gitEnvironment = { ...environment, PATH: dirname(git), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config };
    const initialized = await runCaptured(git, ['init', '--template=' + template, project],
      { cwd: project, env: gitEnvironment, timeoutMs: 10000 });
    assert.equal(initialized.code, 0);
    const run = await invoke({ workspace: project, model: 'cli-write', allowWrite: true, prompt: '更新两个合成文本文件' },
      { environment: gitEnvironment });
    assert.ok(run.events.some(event => event.type === 'tool' && event.tool === 'write_file' && event.success));
    assert.equal(await readFile(join(project, 'approved-one.txt'), 'utf8'), 'IDE_NATIVE_FIXTURE');
    const changes = run.events.find(event => event.type === 'notice' && event.kind === 'file-stats');
    assert.ok(changes && changes.additions >= 1 && changes.deletions >= 1 && changes.files >= 1,
      '检查点必须反馈本轮真实文件变更统计');
    assert.equal(typeof changes.exact, 'boolean');
    assert.ok(run.result.checkpointId);
  });
  await check('风险操作逐次审批且拒绝不删除文件', async () => {
    await writeFile(join(workspace, 'approval-one.txt'), 'keep-one');
    await writeFile(join(workspace, 'approval-two.txt'), 'keep-two');
    const run = await invoke({ model: 'cli-approval', allowWrite: true });
    assert.ok(run.events.some(event => event.type === 'approval' && event.approvalId));
    assert.equal(await readFile(join(workspace, 'approval-one.txt'), 'utf8'), 'keep-one');
    assert.equal(await readFile(join(workspace, 'approval-two.txt'), 'utf8'), 'keep-two');
  });
  await check('审批期间通道断开会协作停止', async () => {
    const run = await invoke({ model: 'cli-approval', allowWrite: true }, { eofOnApproval: true });
    assert.equal(run.code, 5);
    assert.equal(await readFile(join(workspace, 'approval-one.txt'), 'utf8'), 'keep-one');
  });
  await check('停止控制不重放任务', async () => {
    const run = await invoke({ model: 'cli-read' }, { cancelOnStart: true });
    assert.equal(run.code, 5);
  });
  const scoped = { model: 'cli-scoped', allowWrite: true, permissionMode: 'confirm-changes',
    prompt: 'SCOPED_FIXTURE_REQUEST：创建两个合成文本文件' };
  const approvals = run => run.events.filter(event => event.type === 'approval');
  let scopedSession;
  await check('更改前确认默认拒绝不落盘', async () => {
    const run = await invoke(scoped);
    assert.equal(approvals(run).length, 2);
    assert.ok(approvals(run).every(event => event.sessionEligible && event.tool === 'write_file' && event.preview.includes('scoped-')));
    await assert.rejects(readFile(join(workspace, 'scoped-one.txt')), /ENOENT/);
  });
  await check('允许一次只执行本次文件操作', async () => {
    const run = await invoke(scoped, { approval: 'approve' });
    assert.equal(approvals(run).length, 2);
    assert.equal(await readFile(join(workspace, 'scoped-two.txt'), 'utf8'), 'IDE_NATIVE_FIXTURE');
    assert.equal(run.result.success, false, '文件落盘不等于独立验证完成');
  });
  await check('同类文件会话授权不重复询问', async () => {
    const run = await invoke(scoped, { approval: 'approve-session' });
    assert.equal(approvals(run).length, 1);
    assert.equal(run.events.filter(event => event.type === 'tool' && event.tool === 'write_file' && event.success).length, 2);
    scopedSession = run.result.sessionId;
  });
  await check('跨进程同会话续接限定文件授权', async () => {
    const run = await invoke({ ...scoped, sessionId: scopedSession, sessionAllowedTools: ['write_file'] });
    assert.equal(approvals(run).length, 0);
    assert.equal(run.events.filter(event => event.type === 'tool' && event.tool === 'write_file' && event.success).length, 2);
  });
  await check('新会话不继承其他会话授权', async () => {
    const run = await invoke(scoped);
    assert.equal(approvals(run).length, 2);
    assert.notEqual(run.result.sessionId, scopedSession);
  });
  await check('逐项审批不可被临时授权绕过', async () => {
    const run = await invoke({ ...scoped, permissionMode: 'ask-all', sessionId: scopedSession, sessionAllowedTools: ['write_file'] });
    assert.equal(approvals(run).length, 2);
    assert.ok(approvals(run).every(event => event.sessionEligible === false));
  });
  await check('文件会话授权不能放行删除', async () => {
    const previous = await invoke({ model: 'cli-success' });
    const run = await invoke({ ...scoped, model: 'cli-approval', sessionId: previous.result.sessionId, sessionAllowedTools: ['write_file'] });
    assert.ok(approvals(run).length > 0);
    assert.ok(approvals(run).every(event => event.sessionEligible === false));
    assert.equal(await readFile(join(workspace, 'approval-one.txt'), 'utf8'), 'keep-one');
  });
  await mkdir(join(workspace, '.codeghost'), { recursive: true });
  const permissions = join(workspace, '.codeghost', 'permissions.json');
  await check('项目强制审批不接受会话授权', async () => {
    await writeFile(permissions, JSON.stringify({ version: 1, ask: ['write_file'] }));
    const run = await invoke({ ...scoped, sessionId: scopedSession, sessionAllowedTools: ['write_file'] });
    assert.equal(approvals(run).length, 2);
    assert.ok(approvals(run).every(event => event.sessionEligible === false));
  });
  await check('项目禁止规则优先于任何批准', async () => {
    await writeFile(permissions, JSON.stringify({ version: 1, deny: ['write_file'] }));
    const run = await invoke({ ...scoped, sessionId: scopedSession, sessionAllowedTools: ['write_file'] }, { approval: 'approve-session' });
    assert.equal(approvals(run).length, 0);
    const blocked = run.events.filter(event => event.type === 'tool' && event.tool === 'write_file');
    assert.equal(blocked.length, 2); assert.ok(blocked.every(event => !event.success));
  });
  await check('上游错误脱敏且不伪装成功', async () => {
    const run = await invoke({ model: 'cli-failure' });
    assert.equal(run.code, 4);
    assert.equal(run.result.success, false);
    assert.ok(!JSON.stringify(run.events).includes('fixture-upstream-sensitive'));
  });
  report.passed = true;
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await fixture.close();
}
