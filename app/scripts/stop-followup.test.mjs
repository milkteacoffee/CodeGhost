// 结构化停止收尾失败（StopFollowupFailure）的判定力测试。
//
// 覆盖四层事实链：
//   1. executionFailure.ts 纯函数：stopFollowupFailure / addStopFollowupFailure（WeakMap + 每阶段首条 +
//      克隆隔离）/ markStopUnconfirmed 透传 followups / 退出码优先级；
//   2. executeHeadless 收尾异常（persistSession 落盘失败 / error 事件回调抛错）不得覆盖停止事实；
//   3. dispatch 链路：子任务停止事实、嵌套恢复上下文、子任务观察失败（subtask_observer）与分发透传；
//   4. 隔离探针进程：真实 runHeadlessRequest（注入 run 与默认 runAgent + 显式 SSE），
//      Git 真实 Node 探针 kill=false + IPC 中断，observer 与 result 回调显式抛错。
//
// 约定：所有 Git 子进程延迟、kill 失败、注入中断、SSE 夹具、observer 抛错都是显式故障注入；
// 夹具清理不是产品停止证据；测试只创建并保留隔离 tmpDir，绝不 stash/clean/reset 真实仓库。
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import childProcess from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.join(HERE, '..');
const FIXTURE = path.join(HERE, 'fixtures', 'stop-followup-process.mjs');

// ── 隔离工作区：真实 Git 仓库，保留不删除；仅 init/config/add/commit ──────────
const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-stop-followup-'));
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('GIT_')) delete env[key];
const git = args => childProcess.execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
git(['init', '-q', '-b', 'main']);
git(['config', 'user.name', 'CodeGhost Test']);
git(['config', 'user.email', 'tests@codeghost.local']);
git(['config', 'core.autocrlf', 'false']);
fs.writeFileSync(path.join(root, 'source.txt'), 'untouched\n');
git(['add', '--', 'source.txt']);
git(['commit', '-q', '-m', 'stop followup fixture']);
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

const {
  stopFollowupFailure, addStopFollowupFailure, getStopFollowupFailures, markStopUnconfirmed,
  getStopUnconfirmed, getStopFailureContext, executionFailureExitCode, markExecutionFailure,
} = await import('../src/api/executionFailure.ts');
const { executeHeadless } = await import('../src/api/headless.ts');
const { executeTool } = await import('../src/api/tools.ts');
const { dispatchSubAgents, dispatchReadOnlySubAgents } = await import('../src/api/subAgentDispatch.ts');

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
const task = (id, extra = {}) => ({ id, title: id, instruction: id, ...extra });
const parent = { workspacePath: root, providerId: 'qwen', model: 'fixture', maxIterations: 4,
  allowedTools: ['git_status', 'read_file', 'write_file', 'dispatch_subagents'] };
const success = (text = 'local evidence', mutated = false) => ({ text, thinking: '', providerId: 'qwen', model: 'fixture',
  usage: { inputTokens: 1, outputTokens: 1 }, usageByRoute: [], contextTokens: 1, switched: false,
  toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated });

async function withIsolationFixture(action) {
  const calls = []; const retained = [];
  const original = globalThis.window.__TAURI_INTERNALS__.invoke;
  globalThis.window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    assert.equal(command, 'refactor_operation');
    if (args.request.operation === 'inspect_isolation') return { commits: 0, elapsedMs: 1 };
    calls.push({ ...args.request });
    if (args.request.operation === 'begin_isolation') {
      const id = `isolated-${crypto.randomUUID()}`;
      const dir = path.join(root, id); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'recovery-marker'), id);
      retained.push({ id, path: dir });
      return { id, path: dir, paths: args.request.paths, status: 'running' };
    }
    return { id: args.request.id, status: args.request.commit ? 'merged' : 'discarded', cleaned: true };
  };
  try { await action(calls, retained); }
  finally { globalThis.window.__TAURI_INTERNALS__.invoke = original; }
}

function runFixture(mode, options = {}) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(process.execPath, ['--import', 'tsx', FIXTURE, root, mode],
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
        child.send({ type: 'interrupt', signal: options.signal ?? 'SIGINT' });
      }
      if (message?.type === 'done') summary = message;
    });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timeout); resolve({ code, signal, summary, stdout, stderr, ready }); });
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// 1. executionFailure.ts 纯函数
// ══════════════════════════════════════════════════════════════════════════════

test('stopFollowupFailure 限定消息长度、保留阶段，并能容忍不可读的错误对象', () => {
  const bounded = stopFollowupFailure('tool_observer', new Error('x'.repeat(5000)));
  assert.equal(bounded.stage, 'tool_observer');
  assert.equal(bounded.message.length, 2000);
  assert.equal(stopFollowupFailure('result_event', '纯文本').message, '纯文本');
  assert.equal(stopFollowupFailure('session_persistence', 42).message, '42');
  // 读取 message 会抛错的对象不得让收尾记录本身失败。
  const unreadable = { toString() { throw new Error('boom'); } };
  const fallback = stopFollowupFailure('plan_observer', unreadable);
  assert.equal(fallback.stage, 'plan_observer');
  assert.ok(fallback.message.length > 0 && fallback.message.length <= 2000);
  const unusual = new Error('placeholder');
  unusual.message = 42;
  assert.equal(stopFollowupFailure('error_event', unusual).message, '42');
  Object.defineProperty(unusual, 'message', { get() { throw new Error('unreadable'); } });
  assert.equal(stopFollowupFailure('error_event', unusual).message, '无法读取收尾错误信息');
});

test('addStopFollowupFailure 只对已标记停止事实的 Error 生效，每阶段保留首条并隔离克隆', () => {
  const error = markStopUnconfirmed(new Error('停止未确认'), validFact());
  addStopFollowupFailure(error, 'tool_observer', new Error('observer-1'));
  addStopFollowupFailure(error, 'tool_observer', new Error('observer-2')); // 同阶段丢弃
  addStopFollowupFailure(error, 'error_event', new Error('event-1'));
  assert.deepEqual(getStopFollowupFailures(error).map(item => [item.stage, item.message]),
    [['tool_observer', 'observer-1'], ['error_event', 'event-1']]);

  // 隔离：调用方拿到的是副本，修改返回值不影响内部存储。
  const returned = getStopFollowupFailures(error);
  returned[0].message = '被篡改';
  assert.equal(getStopFollowupFailures(error)[0].message, 'observer-1');

  // 未标记停止事实的普通 Error、非 Error 一律不生效。
  const plain = new Error('普通错误');
  addStopFollowupFailure(plain, 'tool_observer', new Error('x'));
  assert.deepEqual(getStopFollowupFailures(plain), []);
  addStopFollowupFailure('not-an-error', 'tool_observer', new Error('x'));
  assert.deepEqual(getStopFollowupFailures('not-an-error'), []);
  assert.deepEqual(getStopFollowupFailures(null), []);
});

test('markStopUnconfirmed 透传收尾失败；停止事实优先 exit6；普通错误语义不变', () => {
  const followups = [stopFollowupFailure('tool_observer', new Error('obs'))];
  const context = { sourceTaskId: 'child', tasks: [{ id: 'child', title: 'child', status: 'failed', stopFailure: validFact() }] };
  const error = markStopUnconfirmed(new Error('停止未确认'), validFact(), context, followups);
  assert.deepEqual(getStopFollowupFailures(error), [{ stage: 'tool_observer', message: 'obs' }]);
  // 隔离：修改入参列表不影响已保存的收尾记录。
  followups[0].message = '被篡改';
  assert.equal(getStopFollowupFailures(error)[0].message, 'obs');
  assert.deepEqual(getStopUnconfirmed(error), validFact());
  assert.equal(getStopFailureContext(error).sourceTaskId, 'child');

  // 已取消不代表停止已确认：stop_unconfirmed 仍优先 6；普通分类被取消码 5 覆盖。
  const aborted = new AbortController(); aborted.abort();
  assert.equal(executionFailureExitCode(error, aborted.signal), 6);
  assert.equal(executionFailureExitCode(markExecutionFailure(new Error('c'), 'configuration'), aborted.signal), 5);
  assert.equal(executionFailureExitCode(new Error('plain')), 6);
  assert.deepEqual(getStopFollowupFailures(new Error('无事实')), []);
});

// ══════════════════════════════════════════════════════════════════════════════
// 2. executeHeadless：收尾异常不覆盖停止事实
// ══════════════════════════════════════════════════════════════════════════════

test('executeHeadless 收尾异常不覆盖停止事实：保留 fact/context/primaryError/各阶段且 exit6，下一任务无串扰', async () => {
  const controller = new AbortController();
  const fact = validFact();
  const context = { sourceTaskId: 'child', tasks: [{ id: 'child', title: 'child', status: 'failed', stopFailure: validFact() }] };
  const result = await executeHeadless(
    { prompt: '停止', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
    {
      signal: controller.signal, checkpoint: false,
      // persistSession 只在收尾落盘（最后一条为 text）时抛错。
      persistSession: session => {
        if (Array.isArray(session.messages) && session.messages.at(-1)?.t === 'text') throw new Error('persist-finally-failure');
      },
      onEvent: event => { if (event.type === 'error') throw new Error('error-event-failure'); },
      run: async () => {
        controller.abort();
        throw markStopUnconfirmed(new Error('宿主停止未确认'), fact, context,
          [stopFollowupFailure('tool_observer', new Error('tool-observer-failure'))]);
      },
    },
  );
  assert.equal(result.exitCode, 6, '已取消但停止未确认仍优先 6');
  assert.equal(result.success, false);
  assert.deepEqual(result.payload.stopFailure, fact);
  assert.equal(result.payload.failureKind, 'stop_unconfirmed');
  assert.equal(result.payload.stopPrimaryError, '宿主停止未确认', '必须保留原始停止消息，不被收尾错误覆盖');
  assert.deepEqual(result.payload.stopContext, context);
  assert.deepEqual(result.payload.stopFollowupFailures.map(item => item.stage),
    ['tool_observer', 'session_persistence', 'error_event']);
  assert.match(result.text, /会话收尾保存失败/);

  // 下一任务不得继承停止事实与收尾记录。
  const second = await executeHeadless(
    { prompt: '正常', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
    { checkpoint: false, run: async () => runResult('完成') },
  );
  assert.equal(second.exitCode, 0, JSON.stringify(second.payload));
  assert.equal(second.payload.stopFailure, undefined);
  assert.equal(second.payload.stopFollowupFailures, undefined);
});

test('executeHeadless 停止事实在无收尾异常时保持空收尾列表', async () => {
  const result = await executeHeadless(
    { prompt: '停止', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
    { checkpoint: false, run: async () => { throw markStopUnconfirmed(new Error('停止未确认'), validFact()); } },
  );
  assert.equal(result.exitCode, 6);
  assert.deepEqual(result.payload.stopFollowupFailures, []);
});

test('普通错误路径不吞 onEvent 异常（兼容原行为）', async () => {
  await assert.rejects(() => executeHeadless(
    { prompt: '普通', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
    { checkpoint: false,
      onEvent: event => { if (event.type === 'error') throw new Error('plain-error-callback-boom'); },
      run: async () => { throw new Error('普通失败'); } }),
  /plain-error-callback-boom/);
});

// ══════════════════════════════════════════════════════════════════════════════
// 3. dispatch 链路
// ══════════════════════════════════════════════════════════════════════════════

test('executeTool 把停止收尾失败随事实一起返回，普通错误不带收尾记录', async () => {
  const error = markStopUnconfirmed(new Error('stopped'), validFact(), undefined,
    [stopFollowupFailure('tool_observer', new Error('obs'))]);
  const stopped = await executeTool({ name: 'dispatch_subagents', arguments: { tasks: [] } },
    { workspacePath: root, dispatchSubAgents: async () => { throw error; } });
  assert.equal(stopped.success, false);
  assert.deepEqual(stopped.stopFailure, validFact());
  assert.deepEqual(stopped.stopFollowupFailures, [{ stage: 'tool_observer', message: 'obs' }]);

  const plain = await executeTool({ name: 'dispatch_subagents', arguments: { tasks: [] } },
    { workspacePath: root, dispatchSubAgents: async () => { throw new Error('ordinary'); } });
  assert.equal(plain.success, false);
  assert.equal(plain.stopFailure, undefined);
  assert.equal(plain.stopFollowupFailures, undefined);
});

test('dispatch 保留子任务停止事实、嵌套恢复上下文与收尾失败，观察器异常只增补 subtask_observer', async () => {
  await withIsolationFixture(async (calls, retained) => {
    const childContext = { sourceTaskId: 'leaf', tasks: [{ id: 'leaf', title: 'leaf', status: 'failed', stopFailure: validFact('leaf'),
      isolationRecovery: { id: 'retained-leaf', path: path.join(root, 'retained-leaf'), workspacePath: root, cleanup: 'deferred' } }] };
    const childError = markStopUnconfirmed(new Error('child stopped'), validFact(), childContext,
      [stopFollowupFailure('tool_observer', new Error('child-observer'))]);
    const report = await dispatchSubAgents([task('writer', { paths: ['source.txt'] })], {
      ...parent,
      onSubAgentUpdate: (_batchId, update) => { if (update.stopFailure) throw new Error('subtask-observer-failure'); },
    }, async () => { throw childError; });

    assert.deepEqual(calls.map(item => item.operation), ['begin_isolation']);
    assert.equal(report.tasks[0].status, 'failed');
    assert.deepEqual(report.tasks[0].stopFailure, validFact());
    assert.equal(report.tasks[0].stopFailureContext.sourceTaskId, 'leaf');
    assert.equal(report.tasks[0].isolationRecovery.cleanup, 'deferred');
    assert.ok(fs.existsSync(path.join(retained[0].path, 'recovery-marker')));
    const stages = report.toolResult.stopFollowupFailures.map(item => item.stage);
    assert.ok(stages.includes('tool_observer'), JSON.stringify(stages));
    assert.ok(stages.includes('subtask_observer'), JSON.stringify(stages));
    assert.equal(report.toolResult.stopContext.tasks[0].nested.sourceTaskId, 'leaf');
    assert.equal(report.toolResult.stopContext.tasks[0].nested.tasks[0].isolationRecovery.cleanup, 'deferred');

    // 后续 dispatch 不得继承停止事实、嵌套上下文或收尾记录。
    const clean = await dispatchReadOnlySubAgents([task('fresh')], parent, async () => success());
    assert.equal(clean.toolResult.success, true);
    assert.equal(clean.toolResult.stopFollowupFailures, undefined);
    assert.equal(clean.tasks[0].stopFailure, undefined);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 4. 隔离探针进程：真实 runHeadlessRequest
// ══════════════════════════════════════════════════════════════════════════════
test('addStopFollowupFailure 只认停止标记：普通分类错误不生效，超长收尾消息同样截断', () => {
  // 仅标记 executionFailure（非 stop_unconfirmed）的 Error 不是停止错误，收尾失败不得附加。
  const classified = markExecutionFailure(new Error('内部错误'), 'internal');
  addStopFollowupFailure(classified, 'tool_observer', new Error('x'));
  assert.deepEqual(getStopFollowupFailures(classified), []);
  // 已标记停止事实的错误，超长消息仍截断到 2000。
  const stopped = markStopUnconfirmed(new Error('停止未确认'), validFact());
  addStopFollowupFailure(stopped, 'result_event', new Error('y'.repeat(4000)));
  assert.equal(getStopFollowupFailures(stopped)[0].message.length, 2000);
});

test('dispatch 顶层与每任务分别保留各自收尾失败列表', async () => {
  const stopped = (operation) => markStopUnconfirmed(new Error(`stopped-${operation}`), validFact({ operation }),
    undefined, [stopFollowupFailure('tool_observer', new Error(`obs-${operation}`))]);
  const report = await dispatchReadOnlySubAgents([task('a'), task('b')], parent,
    async instruction => { throw stopped(instruction); });
  assert.deepEqual(report.tasks.map(item => item.stopFollowupFailures.map(failure => failure.message)),
    [['obs-a'], ['obs-b']]);
  assert.deepEqual(report.toolResult.result.tasks.map(item => item.stopFollowupFailures.map(failure => failure.message)),
    [['obs-a'], ['obs-b']]);
  // 顶层 selected task 列表取首个停止任务的事实与收尾失败。
  assert.deepEqual(report.toolResult.stopFollowupFailures.map(failure => failure.message), ['obs-a']);
  assert.equal(report.toolResult.stopContext.sourceTaskId, 'a');
});

test('runHeadlessRequest 注入 run 的停止事实：result 回调抛错仍 exit6、不重试、不冒充交付', async () => {
  const { code, summary, stderr } = await runFixture('injected', { timeoutMs: 30000 });
  assert.ok(summary, `夹具未返回摘要\n${stderr}`);
  assert.equal(code, 6);
  assert.equal(summary.exitCode, 6);
  assert.equal(summary.success, false);
  assert.equal(summary.runCalls, 1, '唯一一次执行尝试');
  assert.equal(summary.fetchCount, 0, '不接触真实 provider');
  assert.equal(summary.failureKind, 'stop_unconfirmed');
  assert.equal(summary.stopPrimaryError, '注入停止未确认');
  assert.equal(summary.stopResultEventDelivered, false, '回调抛错时不得声称结果已交付');
  assert.deepEqual(summary.stages, ['tool_observer', 'session_persistence', 'error_event', 'result_event']);
  assert.equal(summary.errorCallbacks, 1);
  assert.equal(summary.resultCallbacks, 1, '唯一一次终态 result 尝试，无重试');
  assert.equal(summary.signalListenersRestored, true);
  console.log(`EVIDENCE injected exit=${code} stages=${JSON.stringify(summary.stages)} delivered=${summary.stopResultEventDelivered}`);
});

test('真实 runAgent 单工具停止：onEvent tool/error/result 与收尾落盘抛错，事实完整且不执行后续 read_file', async () => {
  const before = snapshot();
  const { code, summary, stderr } = await runFixture('single', { timeoutMs: 60000 });
  assert.ok(summary, `夹具未返回摘要\n${stderr}`);
  assert.equal(code, 6);
  assert.equal(summary.exitCode, 6);
  assert.equal(summary.success, false);
  assert.equal(summary.fetchCount, 1, '停止后不得再请求模型');
  assert.equal(summary.gitSpawns, 1, '真实探针只应启动一次');
  assert.ok(summary.invokes.includes('git_status'), JSON.stringify(summary.invokes));
  assert.ok(!summary.invokes.includes('read_file'), '同批后续工具不得执行');
  assert.equal(summary.interrupted, true);
  assert.equal(summary.failureKind, 'stop_unconfirmed');
  assert.equal(summary.stopFailure.kind, 'git_stop_unconfirmed');
  assert.equal(summary.stopFailure.process_exited, false);
  assert.deepEqual(summary.stages, ['tool_observer', 'session_persistence', 'error_event', 'result_event']);
  assert.equal(summary.stopResultEventDelivered, false);
  assert.equal(summary.errorCallbacks, 1);
  assert.equal(summary.resultCallbacks, 1);
  assert.equal(summary.signalListenersRestored, true);
  // 清理证据：探针同一 pid 且不再存活。
  assert.equal(summary.cleanup.wasAlive, true);
  assert.equal(summary.cleanup.alive, false);
  assert.equal(summary.cleanup.closed, true);
  assert.ok(unchanged(before));
  console.log(`EVIDENCE single exit=${code} fact=${JSON.stringify(summary.stopFailure)} stages=${JSON.stringify(summary.stages)}`);
});

test('真实 runAgent 父/子分发停止：子任务观察失败(subtask_observer)与停止上下文完整，且不执行后续 read_file', async () => {
  const before = snapshot();
  const { code, summary, stderr } = await runFixture('dispatch', { timeoutMs: 60000 });
  assert.ok(summary, `夹具未返回摘要\n${stderr}`);
  assert.equal(code, 6);
  assert.equal(summary.exitCode, 6);
  assert.equal(summary.success, false);
  assert.equal(summary.fetchCount, 2, '父/子各一次模型请求，停止后不再请求');
  assert.equal(summary.gitSpawns, 1);
  assert.ok(!summary.invokes.includes('read_file'), '停止后不得执行同批后续工具');
  assert.equal(summary.failureKind, 'stop_unconfirmed');
  assert.equal(summary.stopContext.sourceTaskId, 'reader');
  assert.deepEqual(summary.stopContext.tasks.map(item => [item.id, item.status]), [['reader', 'failed']]);
  assert.equal(summary.stopContext.tasks[0].stopFailure.kind, 'git_stop_unconfirmed');
  assert.deepEqual(summary.stages, ['subtask_observer', 'tool_observer', 'session_persistence', 'error_event', 'result_event']);
  assert.equal(summary.stopResultEventDelivered, false);
  assert.ok(summary.subTaskUpdates.some(item => item.id === 'reader' && item.stopFailure), JSON.stringify(summary.subTaskUpdates));
  assert.equal(summary.signalListenersRestored, true);
  assert.equal(summary.cleanup.alive, false);
  assert.ok(unchanged(before));
  console.log(`EVIDENCE dispatch exit=${code} context=${JSON.stringify(summary.stopContext)} stages=${JSON.stringify(summary.stages)}`);
});

test('error/result 回调修改事实后抛错，不能篡改返回的原始停止事实与上下文', async () => {
  const { code, summary, stderr } = await runFixture('mutate', { timeoutMs: 30000 });
  assert.ok(summary, stderr);
  assert.equal(summary.error, null);
  assert.equal(code, 6);
  assert.equal(summary.payload.exitCode, 6);
  assert.equal(summary.payload.success, false);
  assert.equal(summary.stopPrimaryError, '注入停止未确认');
  assert.equal(summary.stopFailure.operation, '注入');
  assert.equal(summary.stopContext.tasks.length, 1);
  assert.equal(summary.stopContext.sourceTaskId, 'injected-child');
  assert.equal(summary.stopResultEventDelivered, false);
  assert.deepEqual(summary.stages, ['tool_observer', 'session_persistence', 'error_event', 'result_event']);
  assert.equal(summary.resultCallbacks, 1);
  assert.equal(summary.signalListenersRestored, true);
});

test('真实计划批准后停止失败：计划中断观察器抛错仅附加 plan_observer', async () => {
  const before = snapshot();
  const { code, summary, stderr } = await runFixture('plan', { timeoutMs: 60000 });
  assert.ok(summary, stderr);
  assert.equal(summary.error, null, JSON.stringify(summary.error));
  assert.equal(code, 6);
  assert.equal(summary.fetchCount, 2, '计划与执行各1次模型请求');
  assert.equal(summary.interruptedPlanCallbacks, 1);
  assert.equal(summary.stopFailure.kind, 'git_stop_unconfirmed');
  assert.equal(summary.stopFailure.process_exited, false);
  assert.deepEqual(summary.stages, ['tool_observer', 'plan_observer', 'session_persistence', 'error_event', 'result_event']);
  assert.equal(summary.stopResultEventDelivered, false);
  assert.ok(!summary.invokes.includes('read_file'));
  assert.equal(summary.cleanup.alive, false);
  assert.equal(summary.signalListenersRestored, true);
  assert.ok(unchanged(before));
  console.log(`EVIDENCE plan fetch=${summary.fetchCount} interruptedCallbacks=${summary.interruptedPlanCallbacks} exit=${code} stages=${JSON.stringify(summary.stages)}`);
});

process.on('exit', () => console.log(`EVIDENCE retained fixture workspace: ${root}; SSE/kill/IPC/observer-throw are explicit injections; no stash/clean/reset and no descendant-tree claim`));
