// 结构化停止失败（git_stop_unconfirmed）的判定力测试。
//
// 覆盖四层事实链：
//   1. executionFailure.ts 纯函数：parse / mark / get（WeakMap）/ 退出码优先级；
//   2. Git API 与 executeTool：把宿主 stop_failure 原样带到调用方；
//   3. headless 执行器：检查点准备、取消与恢复的终态与事实；
//   4. 隔离探针进程：真实延迟 Node Git 探针 + kill false/throw + SIGINT/SIGTERM(IPC)
//      与真实 runAgent + 显式 SSE 夹具。
//
// 约定：所有 Git 子进程延迟、kill 失败、管道错误都是显式故障注入；夹具清理不是产品
// 停止证据；测试启动/收尾只创建并保留隔离 tmpDir，绝不 stash/clean/reset 真实仓库。
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.join(HERE, '..');
const FIXTURE = path.join(HERE, 'fixtures', 'git-stop-failure-process.mjs');

// ── 隔离工作区：真实 Git 仓库，保留不删除；仅 init/config/add/commit ──────────
const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-git-stop-failure-'));
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('GIT_')) delete env[key];
const git = args => childProcess.execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
git(['init', '-q', '-b', 'main']);
git(['config', 'user.name', 'CodeGhost Test']);
git(['config', 'user.email', 'tests@codeghost.local']);
git(['config', 'core.autocrlf', 'false']);
fs.writeFileSync(path.join(root, 'source.txt'), 'untouched\n');
git(['add', '--', 'source.txt']);
git(['commit', '-q', '-m', 'stop failure fixture']);
const snapshot = () => ['.git/HEAD', '.git/index', 'source.txt'].map(file => ({ file,
  bytes: fs.readFileSync(path.join(root, file)), mtime: fs.statSync(path.join(root, file), { bigint: true }).mtimeNs }));
const unchanged = before => before.every(item => fs.readFileSync(path.join(root, item.file)).equals(item.bytes)
  && fs.statSync(path.join(root, item.file), { bigint: true }).mtimeNs === item.mtime);

// ── 最小 WebView 垫片：TS API 模块在 WebView 之外加载所需 ─────────────────────
const storage = new Map();
const defaultInvoke = async () => null;
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => { storage.set(key, String(value)); },
  removeItem: key => { storage.delete(key); },
  clear: () => storage.clear(),
  key: index => [...storage.keys()][index] ?? null,
  get length() { return storage.size; },
};
globalThis.window = {
  __TAURI_INTERNALS__: { invoke: defaultInvoke },
  __TAURI__: { core: { invoke: defaultInvoke } },
  __CODEGHOST_TEST__: true,
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
globalThis.__TAURI_INTERNALS__ = globalThis.window.__TAURI_INTERNALS__;
(await import('../src/__tests__/persistent-kv-fixture.ts')).installPersistentKvFixture();
if (!globalThis.navigator) globalThis.navigator = { userAgent: 'CodeGhost-Test', platform: process.platform };
if (!globalThis.document) globalThis.document = { addEventListener: () => undefined, removeEventListener: () => undefined };

const { parseGitStopFailure, markStopUnconfirmed, getStopUnconfirmed, executionFailureExitCode, markExecutionFailure } =
  await import('../src/api/executionFailure.ts');
const { gitStatus, gitTrackedFiles } = await import('../src/api/git.ts');
const { executeTool } = await import('../src/api/tools.ts');
const { executeHeadless, defaultCheckpointTargets } = await import('../src/api/headless.ts');

const originalInvoke = globalThis.window.__TAURI_INTERNALS__.invoke;
const stubInvoke = handler => { globalThis.window.__TAURI_INTERNALS__.invoke = handler; };
const restoreInvoke = () => { globalThis.window.__TAURI_INTERNALS__.invoke = originalInvoke; };

/** 一个通过 parseGitStopFailure 的有效事实。 */
const validFact = (overrides = {}) => ({
  kind: 'git_stop_unconfirmed', operation: '状态', cleanup_timeout_ms: 2000,
  process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false,
  stream_error: false, kill_error: '返回false', ...overrides,
});
const runResult = text => ({
  text, thinking: '', providerId: 'p1', model: 'm1',
  usage: { inputTokens: 10, outputTokens: 20, estimated: false },
  usageByRoute: [{ providerId: 'p1', model: 'm1', phase: 'executor', inputTokens: 10, outputTokens: 20 }],
  contextTokens: 100, switched: false, toolCalls: 1, rejectedCalls: 0, mutated: false,
});

function runFixture(mode, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(process.execPath, ['--import', 'tsx', FIXTURE, root, mode, ...args],
      { cwd: APP_ROOT, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let summary = null;
    let ready = false;
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`夹具 ${mode} 超时\n${stderr}`)); }, options.timeoutMs ?? 60000);
    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('message', message => {
      if (message?.type === 'ready') {
        ready = true;
        // Windows 上 child.kill(SIGINT) 会强杀进程，因此由父进程显式注入信号事件。
        if (options.signal) child.send({ type: 'interrupt', signal: options.signal });
      }
      if (message?.type === 'done') summary = message;
    });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timeout); resolve({ code, signal, summary, stdout, stderr, ready }); });
  });
}

const assertCompleteFact = fact => {
  assert.ok(fact && typeof fact === 'object', '缺失 stop_failure');
  assert.equal(fact.kind, 'git_stop_unconfirmed');
  assert.equal(typeof fact.operation, 'string');
  assert.ok(fact.operation.trim().length > 0 && fact.operation.length <= 128, `operation=${fact.operation}`);
  assert.equal(fact.cleanup_timeout_ms, 2000);
  for (const flag of ['process_exited', 'stdout_eof', 'stderr_eof', 'close_received', 'stream_error']) {
    assert.equal(typeof fact[flag], 'boolean', `${flag} 必须是布尔`);
  }
  assert.equal(typeof fact.kill_error, 'string');
  assert.ok(fact.kill_error.length <= 2000);
  assert.deepEqual(parseGitStopFailure(fact), fact, '宿主事实必须通过解析器自证');
};

test('parseGitStopFailure 接受有效事实，拒绝畸形或自相矛盾的元数据', () => {
  const fact = validFact();
  assert.deepEqual(parseGitStopFailure(fact), fact);
  // stream_error=true 时即便其余全部为真也仍是「未确认」事实。
  const errored = validFact({ process_exited: true, stdout_eof: true, stderr_eof: true, close_received: true, stream_error: true });
  assert.deepEqual(parseGitStopFailure(errored), errored);

  const rejects = [
    undefined, null, 0, 'git_stop_unconfirmed', [], [{ kind: 'git_stop_unconfirmed' }],
    { ...fact, kind: 'other' },
    { ...fact, operation: '' }, { ...fact, operation: '   ' }, { ...fact, operation: 'x'.repeat(129) }, { ...fact, operation: 7 },
    { ...fact, cleanup_timeout_ms: 0 }, { ...fact, cleanup_timeout_ms: 2001 }, { ...fact, cleanup_timeout_ms: 1.5 },
    { ...fact, cleanup_timeout_ms: '2000' }, { ...fact, cleanup_timeout_ms: undefined },
    { ...fact, kill_error: 7 }, { ...fact, kill_error: 'x'.repeat(2001) },
    { ...fact, process_exited: 1 }, { ...fact, stdout_eof: 'yes' }, { ...fact, stderr_eof: null },
    { ...fact, close_received: undefined }, { ...fact, stream_error: 'false' },
    // 全绿：进程已退出、双管道 EOF、close 且无流错误 —— 这是「已确认停止」，不是失败事实。
    validFact({ process_exited: true, stdout_eof: true, stderr_eof: true, close_received: true }),
  ];
  for (const value of rejects) assert.equal(parseGitStopFailure(value), undefined, JSON.stringify(value));
});

test('markStopUnconfirmed/getStopUnconfirmed 保留事实并隔离克隆', () => {
  const fact = validFact();
  const error = new Error('任意 English 或中文消息都不影响分类');
  assert.equal(markStopUnconfirmed(error, fact), error);
  assert.deepEqual(getStopUnconfirmed(error), fact);
  assert.equal(executionFailureExitCode(error), 6);

  // 隔离：标记后修改输入对象，不应影响已保存的事实。
  fact.operation = '被篡改';
  assert.equal(getStopUnconfirmed(error).operation, '状态');
  // 隔离：调用方拿到的是副本，修改返回值不影响内部存储。
  const returned = getStopUnconfirmed(error);
  returned.kill_error = '被篡改';
  returned.process_exited = true;
  assert.equal(getStopUnconfirmed(error).kill_error, '返回false');
  assert.equal(getStopUnconfirmed(error).process_exited, false);

  // 只有 Error 实例能携带事实；纯文本/非 Error 一律未分类。
  assert.equal(getStopUnconfirmed(new Error('无事实')), undefined);
  assert.equal(getStopUnconfirmed('git_stop_unconfirmed'), undefined);
  assert.equal(getStopUnconfirmed(null), undefined);
});

test('executionFailureExitCode 停止未确认优先于已取消；纯中文文本不构成分类', () => {
  const aborted = new AbortController(); aborted.abort();
  const stopped = markStopUnconfirmed(new Error('宿主已取消但仍需人工核查'), validFact());
  // 已取消不代表停止已确认：stop_unconfirmed 仍优先 6。
  assert.equal(executionFailureExitCode(stopped, aborted.signal), 6);

  // 未取消时按分类：配置 3 / 供应商 4 / 内部 6。
  assert.equal(executionFailureExitCode(markExecutionFailure(new Error('配置'), 'configuration')), 3);
  assert.equal(executionFailureExitCode(markExecutionFailure(new Error('供应商'), 'provider')), 4);
  assert.equal(executionFailureExitCode(markExecutionFailure(new Error('内部'), 'internal')), 6);
  // 已取消时，取消码 5 覆盖普通分类，但唯独覆盖不了 stop_unconfirmed（上方已断言为 6）。
  assert.equal(executionFailureExitCode(markExecutionFailure(new Error('配置'), 'configuration'), aborted.signal), 5);
  assert.equal(executionFailureExitCode(markExecutionFailure(new Error('供应商'), 'provider'), aborted.signal), 5);
  assert.equal(executionFailureExitCode(markExecutionFailure(new Error('内部'), 'internal'), aborted.signal), 5);

  // 普通取消（无停止事实）仍为 5；纯中文错误文字不能推断为停止未确认。
  assert.equal(executionFailureExitCode(new Error('仅中文文字，没有事实'), aborted.signal), 5);
  assert.equal(getStopUnconfirmed(new Error('停止未确认')), undefined);
  assert.equal(parseGitStopFailure('停止未确认'), undefined);
  assert.equal(parseGitStopFailure({ kind: 'git_stop_unconfirmed', operation: '停止未确认' }), undefined);
  // 未分类且未取消 → 6（内部错误），但不是 stop_unconfirmed。
  assert.equal(executionFailureExitCode(new Error('仅中文文字，没有事实')), 6);
});

test('Git API 保留宿主停止事实，拒绝无效事实', async () => {
  try {
    const fact = validFact({ operation: '文件清单' });
    stubInvoke(async (command) => {
      if (command === 'git_status' || command === 'git_list_files') {
        return { success: false, error: '宿主停止未确认', stop_failure: fact };
      }
      return null;
    });
    await assert.rejects(() => gitStatus('D:/repo', 'D:/repo'), error => {
      assert.deepEqual(getStopUnconfirmed(error), fact);
      assert.equal(executionFailureExitCode(error), 6);
      assert.match(error.message, /宿主停止未确认/);
      return true;
    });
    await assert.rejects(() => gitTrackedFiles('D:/repo', 'D:/repo'), error => {
      assert.deepEqual(getStopUnconfirmed(error), fact);
      return true;
    });

    // 自相矛盾的「全绿」事实不被采信：只保留普通错误。
    stubInvoke(async () => ({ success: false, error: '普通失败',
      stop_failure: validFact({ process_exited: true, stdout_eof: true, stderr_eof: true, close_received: true }) }));
    await assert.rejects(() => gitStatus('D:/repo', 'D:/repo'), error => {
      assert.equal(getStopUnconfirmed(error), undefined);
      assert.equal(error.message, '普通失败');
      return true;
    });
  } finally { restoreInvoke(); }
});

test('executeTool 把停止事实作为 stopFailure 返回，普通错误不带事实', async () => {
  try {
    const fact = validFact({ operation: '状态' });
    stubInvoke(async command => command === 'git_status'
      ? { success: false, error: 'Git 停止未确认', stop_failure: fact }
      : null);
    const stopped = await executeTool({ name: 'git_status', arguments: { repo_path: '.' } }, { workspacePath: 'D:/repo' });
    assert.equal(stopped.success, false);
    assert.deepEqual(stopped.stopFailure, fact);

    stubInvoke(async () => { throw new Error('普通宿主错误'); });
    const plain = await executeTool({ name: 'git_status', arguments: { repo_path: '.' } }, { workspacePath: 'D:/repo' });
    assert.equal(plain.success, false);
    assert.equal(plain.stopFailure, undefined);
    assert.match(plain.error, /普通宿主错误/);
  } finally { restoreInvoke(); }
});

test('defaultCheckpointTargets 不吞停止失败，普通失败仍降级为空清单', async () => {
  try {
    const fact = validFact({ operation: '文件清单' });
    stubInvoke(async () => ({ success: false, error: 'Git 停止未确认', stop_failure: fact }));
    await assert.rejects(() => defaultCheckpointTargets('D:/repo'), error => {
      assert.deepEqual(getStopUnconfirmed(error), fact);
      return true;
    });

    stubInvoke(async () => ({ success: false, error: '不是 Git 仓库' }));
    assert.deepEqual(await defaultCheckpointTargets('D:/repo'), []);

    stubInvoke(async () => ({ success: true, data: ['a.txt', 'dir/', '.codeghost/x', 'b.txt'] }));
    assert.deepEqual(await defaultCheckpointTargets('D:/repo'), ['a.txt', 'b.txt']);
  } finally { restoreInvoke(); }
});

test('headless 检查点准备遇停止失败：不进入 run、不发快照告警、终态 6', async () => {
  const fact = validFact({ operation: '文件清单' });
  const events = [];
  let runs = 0;
  const result = await executeHeadless(
    { prompt: '改文件', workspace: 'D:/repo', outputFormat: 'json', allowWrite: true },
    { run: async () => { runs += 1; return runResult('不应到达'); }, onEvent: event => events.push(event),
      listCheckpointTargets: async () => { throw markStopUnconfirmed(new Error('检查点停止未确认'), fact); } },
  );
  assert.equal(runs, 0, '停止失败不得进入 run');
  assert.equal(result.exitCode, 6);
  assert.equal(result.success, false);
  assert.equal(result.payload.failureKind, 'stop_unconfirmed');
  assert.deepEqual(result.payload.stopFailure, fact);
  assert.ok(!events.some(event => String(event.message).includes('不可自动撤销')), '不得冒充快照告警');
  const errorEvent = events.find(event => event.type === 'error');
  assert.deepEqual(errorEvent?.stopFailure, fact);
  assert.equal(errorEvent?.exitCode, 6);
});

test('普通已确认取消仍为 exit 5，且不带停止事实', async () => {
  const controller = new AbortController();
  controller.abort(new Error('宿主取消'));
  const events = [];
  const result = await executeHeadless(
    { prompt: '任务', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
    { signal: controller.signal, checkpoint: false, onEvent: event => events.push(event),
      run: async () => { throw new Error('普通取消错误'); } },
  );
  assert.equal(result.exitCode, 5);
  assert.equal(result.payload.failureKind, undefined);
  assert.equal(result.payload.stopFailure, undefined);
  const errorEvent = events.find(event => event.type === 'error');
  assert.equal(errorEvent?.stopFailure, undefined);
});

test('停止失败后下一任务无串扰：事实不残留，正常任务回到 0', async () => {
  const fact = validFact();
  const first = await executeHeadless(
    { prompt: '第一任务', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
    { checkpoint: false, run: async () => { throw markStopUnconfirmed(new Error('停止未确认'), fact); } },
  );
  assert.equal(first.exitCode, 6);
  assert.equal(first.payload.failureKind, 'stop_unconfirmed', JSON.stringify(first.payload));
  assert.deepEqual(first.payload.stopFailure, fact);

  const second = await executeHeadless(
    { prompt: '第二任务', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
    { checkpoint: false, run: async () => runResult('第二任务完成') },
  );
  assert.equal(second.exitCode, 0, JSON.stringify(second.payload));
  assert.equal(second.success, true);
  assert.equal(second.payload.failureKind, undefined);
  assert.equal(second.payload.stopFailure, undefined);
  assert.equal(second.text, '第二任务完成');
});

test('Node 桥 2 秒未确认生成结构化 stop_failure（kill false / throw）', async () => {
  const before = snapshot();
  for (const behavior of ['false', 'throw']) {
    const { summary, stderr } = await runFixture('bridge', [behavior], { timeoutMs: 30000 });
    assert.ok(summary, `夹具未返回摘要\n${stderr}`);
    assert.equal(summary.failure, null, JSON.stringify(summary));
    assert.equal(summary.gitSpawns, 1, '真实探针只应启动一次直接 Git 进程');
    assert.ok(summary.elapsed >= 1900 && summary.elapsed < 5000, `elapsed=${summary.elapsed}`);
    assert.equal(summary.result.success, false);
    assert.equal(summary.result.data, undefined);
    assertCompleteFact(summary.result.stop_failure);
    assert.equal(summary.result.stop_failure.process_exited, false);
    assert.equal(summary.result.stop_failure.stdout_eof, false);
    assert.equal(summary.result.stop_failure.stderr_eof, false);
    assert.equal(summary.result.stop_failure.close_received, false);
    assert.equal(summary.result.stop_failure.stream_error, false);
    assert.match(summary.result.stop_failure.kill_error, behavior === 'throw' ? /injected kill failure/ : /返回false/);
    assert.match(summary.result.error, /停止未确认/);
    // 夹具清理（SIGKILL）不是产品停止证据，但必须确认没有残留活进程。
    assert.equal(summary.directClose.wasAlive, true);
    assert.equal(summary.directClose.alive, false);
    console.log(`EVIDENCE bridge kill=${behavior} elapsed=${summary.elapsed.toFixed(1)}ms fact=${JSON.stringify(summary.result.stop_failure)}`);
  }
  assert.ok(unchanged(before), '停止失败不得改动 HEAD/index/source');
});

test('独立进程 SIGINT/SIGTERM 任务信号：headless 终态 exit 6 且事实完整', async () => {
  const before = snapshot();
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const { code, summary, ready, stderr } = await runFixture('headless', [signal, 'false'], { signal, timeoutMs: 40000 });
    assert.ok(summary, `夹具未返回摘要\n${stderr}`);
    assert.equal(ready, true, '必须先确认 ready 再注入信号，避免宿主启动竞态');
    assert.equal(code, 6, `进程退出码应为 6（${signal}）`);
    assert.equal(summary.exitCode, 6);
    assert.equal(summary.success, false);
    assert.equal(summary.runCalls, 1);
    assert.equal(summary.agentSignalAborted, true);
    assert.equal(summary.terminalCount, 1, '唯一终态');
    assert.equal(summary.terminalExitCode, 6);
    assert.equal(summary.payload.failureKind, 'stop_unconfirmed');
    assertCompleteFact(summary.payload.stopFailure);
    assert.equal(summary.payload.stopFailure.process_exited, false);
    assert.equal(summary.payload.stopFailure.stream_error, false);
    assert.match(summary.payload.stopFailure.kill_error, /返回false/);
    assert.deepEqual(summary.errorEvent?.stopFailure, summary.payload.stopFailure, '错误事件必须携带同一事实');
    assert.deepEqual(summary.listeners, summary.initialListeners, '信号监听器不得泄漏');
    console.log(`EVIDENCE headless ${signal} code=${code} fact=${JSON.stringify(summary.payload.stopFailure)}`);
  }
  assert.ok(unchanged(before));
});

test('无任务取消（cancel=false）时停止失败仍为 exit 6', async () => {
  const before = snapshot();
  const { code, summary, stderr } = await runFixture('headless', ['none', 'false'], { timeoutMs: 40000 });
  assert.ok(summary, `夹具未返回摘要\n${stderr}`);
  assert.equal(code, 6);
  assert.equal(summary.exitCode, 6);
  assert.equal(summary.agentSignalAborted, false, '本用例不注入任务取消');
  assert.equal(summary.terminalCount, 1);
  assert.equal(summary.terminalExitCode, 6);
  assert.equal(summary.payload.failureKind, 'stop_unconfirmed');
  assertCompleteFact(summary.payload.stopFailure);
  // 无任务取消，收尾由显式注入的管道读取错误触发。
  assert.equal(summary.payload.stopFailure.stream_error, true);
  assert.deepEqual(summary.errorEvent?.stopFailure, summary.payload.stopFailure);
  assert.ok(unchanged(before));
  console.log(`EVIDENCE headless cancel=false code=${code} fact=${JSON.stringify(summary.payload.stopFailure)}`);
});

test('真实 runAgent + 显式 SSE：onToolCall 保留失败事实，不续模型/工具，终态 6', async () => {
  const before = snapshot();
  const { code, summary, stderr } = await runFixture('agent', [], { timeoutMs: 60000 });
  assert.ok(summary, `夹具未返回摘要\n${stderr}`);
  assert.equal(code, 0, '夹具自身正常退出；任务终态由 summary.exitCode 表达');
  assert.equal(summary.fetchCount, 1, '工具失败后不得再请求模型');
  assert.equal(summary.gitSpawns, 1);
  assert.ok(summary.invokes.includes('git_status'), JSON.stringify(summary.invokes));
  assert.ok(!summary.invokes.includes('read_file'), '同批后续工具不得执行');
  assert.equal(summary.toolObservations.length, 1, JSON.stringify(summary.toolObservations));
  const observed = summary.toolObservations[0];
  assert.equal(observed.name, 'git_status');
  assert.equal(observed.success, false);
  assertCompleteFact(observed.stopFailure);
  assert.equal(observed.stopFailure.process_exited, false);
  // 任务信号在工具失败期间已中止，但抛出的是带事实的停止错误，而非 AbortError。
  assert.equal(summary.agentSignalAborted, true);
  assert.notEqual(summary.errorName, 'AbortError');
  assertCompleteFact(summary.stopFailure);
  assert.deepEqual(summary.stopFailure, observed.stopFailure);
  assert.equal(summary.exitCode, 6, '已取消但停止未确认仍优先 6');
  assert.ok(unchanged(before));
  console.log(`EVIDENCE agent fetch=${summary.fetchCount} invokes=${JSON.stringify(summary.invokes)} fact=${JSON.stringify(summary.stopFailure)}`);
});

test('独立审查材料及执行器不吞停止未确认，普通审查错误仍保持 incomplete', async () => {
  const { collectReviewMaterial, runIndependentReview } = await import('../src/api/reviewAgent.ts');
  const fact = validFact();
  const parent = { providerId: 'p1', model: 'm1', workspacePath: root };
  const status = { success: true, data: { branch: 'main', is_clean: false,
    files: [{ path: 'source.txt', status: 'modified', staged: false, unstaged: true }] } };
  try {
    stubInvoke(async command => command === 'git_status' ? status : { success: false, error: 'localized error', stop_failure: fact });
    await assert.rejects(collectReviewMaterial(root), error => !!getStopUnconfirmed(error));
    await assert.rejects(runIndependentReview(root, { parent }), error => !!getStopUnconfirmed(error));
    stubInvoke(async command => command === 'git_status' ? status : { success: true, data: 'diff --git a/source.txt b/source.txt\n+new\n' });
    await assert.rejects(runIndependentReview(root, { parent,
      executor: async () => { throw markStopUnconfirmed(new Error('review stopped'), fact); } }), error => !!getStopUnconfirmed(error));
    const ordinary = await runIndependentReview(root, { parent, executor: async () => { throw new Error('ordinary review failure'); } });
    assert.match(ordinary.report.incomplete, /ordinary review failure/);
  } finally { restoreInvoke(); }
});

test('真实 review_changes 主工具停止失败会留存观察并阻断后续模型和工具', async () => {
  const before = snapshot();
  const { summary, stderr } = await runFixture('review', [], { timeoutMs: 60000 });
  assert.ok(summary, stderr);
  assert.equal(summary.fetchCount, 1);
  assert.equal(summary.toolObservations.length, 1);
  assert.equal(summary.toolObservations[0].name, 'review_changes');
  assertCompleteFact(summary.toolObservations[0].stopFailure);
  assertCompleteFact(summary.stopFailure);
  assert.equal(summary.exitCode, 6);
  assert.ok(!summary.invokes.includes('read_file'));
  assert.ok(unchanged(before));
});

process.on('exit', () => console.log(`EVIDENCE retained fixture workspace: ${root}; delays/kill failures/pipe errors are explicit injections; no stash/clean/reset and no descendant-tree claim`));
