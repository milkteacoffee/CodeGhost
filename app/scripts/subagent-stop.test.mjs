import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'codeghost-subagent-stop-'));
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('GIT_')) delete env[key];
const git = args => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
git(['init', '-q', '-b', 'main']);
git(['config', 'user.name', 'CodeGhost Test']);
git(['config', 'user.email', 'tests@codeghost.local']);
git(['config', 'core.autocrlf', 'false']);
writeFileSync(join(root, 'source.txt'), 'untouched\n');
git(['add', 'source.txt']);
git(['commit', '-q', '-m', 'subagent stop fixture']);
const snapshot = () => ['source.txt', '.git/HEAD', '.git/index'].map(file => ({ file,
  bytes: readFileSync(join(root, file)), mtime: statSync(join(root, file), { bigint: true }).mtimeNs }));
const unchanged = before => assert.ok(before.every(item => readFileSync(join(root, item.file)).equals(item.bytes)
  && statSync(join(root, item.file), { bigint: true }).mtimeNs === item.mtime));
const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key), clear: () => storage.clear() };
const unavailable = async () => null;
globalThis.window = { __TAURI_INTERNALS__: { invoke: unavailable }, __CODEGHOST_TEST__: true,
  dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} };
globalThis.__TAURI_INTERNALS__ = globalThis.window.__TAURI_INTERNALS__;
(await import('../src/__tests__/persistent-kv-fixture.ts')).installPersistentKvFixture();
const { SubAgentScheduler } = await import('../src/api/subAgents.ts');
const { dispatchSubAgents, dispatchReadOnlySubAgents } = await import('../src/api/subAgentDispatch.ts');
const { runWriteSubAgentIsolated } = await import('../src/api/subAgentIsolation.ts');
const { markStopUnconfirmed, getStopUnconfirmed, getStopFailureContext, executionFailureExitCode } = await import('../src/api/executionFailure.ts');
const { executeTool } = await import('../src/api/tools.ts');
const { executeHeadless } = await import('../src/api/headless.ts');
const fact = (operation = 'history') => ({ kind: 'git_stop_unconfirmed', operation, cleanup_timeout_ms: 2000,
  process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: 'false' });
const stopped = (operation = 'history') => markStopUnconfirmed(new Error('localized failure'), fact(operation));
const success = (text = 'local evidence', mutated = false) => ({ text, thinking: '', providerId: 'qwen', model: 'fixture',
  usage: { inputTokens: 1, outputTokens: 1 }, usageByRoute: [], contextTokens: 1, switched: false,
  toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated });
const input = (id, extra = {}) => ({ id, title: id, instruction: id, workspacePath: root, ...extra });
const task = (id, extra = {}) => ({ id, title: id, instruction: id, ...extra });
const parent = { workspacePath: root, providerId: 'qwen', model: 'fixture', maxIterations: 4,
  allowedTools: ['git_status', 'read_file', 'write_file', 'dispatch_subagents'] };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('scheduler retains failure even when task aborted, blocks queued and dependent work', async () => {
  const started = [];
  const updates = [];
  const controller = new AbortController();
  const scheduler = new SubAgentScheduler({ maxParallelRuns: 1, readOnly: true,
    onTaskUpdate: update => updates.push(update), executor: async instruction => {
      started.push(instruction); controller.abort(); throw stopped();
    } });
  scheduler.addTasks([input('a'), input('independent'), input('dependent', { dependsOn: ['a'] })]);
  const tasks = await scheduler.run(() => ({ ...parent, signal: controller.signal }));
  assert.deepEqual(tasks.map(item => item.status), ['failed', 'blocked', 'blocked']);
  assert.deepEqual(started, ['a']);
  assert.deepEqual(tasks[0].stopFailure, fact());
  assert.equal(tasks[1].stopFailureSourceTaskId, 'a');
  assert.ok(updates.some(item => item.id === 'a' && item.stopFailure));
  tasks[0].stopFailure.operation = 'external mutation';
  assert.equal(scheduler.listTasks()[0].stopFailure.operation, 'history');
  assert.throws(() => scheduler.addTasks([input('new')]), /停止未确认/);
});

test('barrier requests sibling abort but waits for its actual executor return', async () => {
  const ready = deferred(); const gate = deferred(); const siblingEnd = deferred();
  let starts = 0; let siblingAbort = false; let returned = false;
  const scheduler = new SubAgentScheduler({ maxParallelRuns: 2, readOnly: true, executor: async (instruction, options) => {
    if (++starts === 2) ready.resolve();
    if (instruction === 'origin') { await gate.promise; throw stopped(); }
    options.signal.addEventListener('abort', () => { siblingAbort = true; siblingEnd.resolve(); }, { once: true });
    await siblingEnd.promise;
    await gateAfterAbort.promise;
    return success();
  } });
  const gateAfterAbort = deferred();
  scheduler.addTasks([input('origin'), input('sibling'), input('queued')]);
  const execution = scheduler.run(() => parent).then(value => { returned = true; return value; });
  await ready.promise; gate.resolve(); await siblingEnd.promise;
  assert.equal(siblingAbort, true); assert.equal(returned, false);
  assert.equal(scheduler.listTasks()[2].status, 'blocked');
  gateAfterAbort.resolve();
  const tasks = await execution;
  assert.deepEqual(tasks.map(item => item.status), ['failed', 'failed', 'blocked']);
  assert.equal(tasks[1].stopFailureSourceTaskId, 'origin');
  assert.deepEqual(tasks[1].stopFailure, fact());
});

test('ordinary error retains prior semantics: unrelated work runs and dependency blocks', async () => {
  const scheduler = new SubAgentScheduler({ maxParallelRuns: 1, readOnly: true,
    executor: async instruction => { if (instruction === 'bad') throw new Error('ordinary failure'); return success(); } });
  scheduler.addTasks([input('bad'), input('other'), input('dep', { dependsOn: ['bad'] })]);
  const tasks = await scheduler.run(() => parent);
  assert.deepEqual(tasks.map(item => item.status), ['failed', 'completed', 'blocked']);
  assert.equal(tasks[0].stopFailure, undefined);
});

test('dispatch aggregation carries per-task stop facts and context to parent ToolResult', async () => {
  const report = await dispatchReadOnlySubAgents([task('source'), task('dep', { depends_on: ['source'] })], parent,
    async () => { throw stopped(); });
  assert.equal(report.toolResult.success, false);
  assert.deepEqual(report.toolResult.stopFailure, fact());
  assert.equal(report.toolResult.stopContext.sourceTaskId, 'source');
  assert.deepEqual(report.toolResult.stopContext.tasks.map(item => item.status), ['failed', 'blocked']);
  assert.deepEqual(report.toolResult.result.tasks[0].stopFailure, fact());
});

test('nested dispatch retains both ancestor and leaf context', async () => {
  const outer = await dispatchReadOnlySubAgents([task('outer')], parent, async (_instruction, options) => {
    const inner = await dispatchReadOnlySubAgents([task('leaf')], options, async () => { throw stopped('leaf'); });
    throw markStopUnconfirmed(new Error(inner.toolResult.error), inner.toolResult.stopFailure, inner.toolResult.stopContext);
  });
  assert.equal(outer.toolResult.stopContext.sourceTaskId, 'outer');
  assert.equal(outer.toolResult.stopContext.tasks[0].nested.sourceTaskId, 'leaf');
  assert.equal(outer.toolResult.stopContext.tasks[0].nested.tasks[0].stopFailure.operation, 'leaf');
});

async function withIsolationFixture(action) {
  const calls = []; const retained = [];
  const original = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    assert.equal(command, 'refactor_operation');
    if (args.request.operation === 'inspect_isolation') return { commits: 0, elapsedMs: 1 };
    calls.push({ ...args.request });
    if (args.request.operation === 'begin_isolation') {
      const id = `isolated-${crypto.randomUUID()}`;
      const path = join(root, id); mkdirSync(path); writeFileSync(join(path, 'recovery-marker'), id);
      retained.push({ id, path });
      return { id, path, paths: args.request.paths, status: 'running' };
    }
    return { id: args.request.id, status: args.request.commit ? 'merged' : 'discarded', cleaned: true };
  };
  try { await action(calls, retained); }
  finally { window.__TAURI_INTERNALS__.invoke = original; }
}

test('write task stop retains isolation marker and does not call finish for commit or discard', async () => {
  await withIsolationFixture(async (calls, retained) => {
    const report = await dispatchSubAgents([task('write', { paths: ['source.txt'] })], parent, async () => { throw stopped(); });
    assert.deepEqual(calls.map(item => item.operation), ['begin_isolation']);
    assert.equal(report.tasks[0].status, 'failed');
    assert.equal(report.tasks[0].isolationRecovery.cleanup, 'deferred');
    assert.ok(existsSync(join(retained[0].path, 'recovery-marker')));
    assert.deepEqual(report.toolResult.stopContext.tasks[0].isolationRecovery, report.tasks[0].isolationRecovery);
  });
});

test('batch abort reason prevents running write sibling from merging or discarding', async () => {
  await withIsolationFixture(async (calls, retained) => {
    const allStarted = deferred(); const gate = deferred(); let started = 0;
    const reportPromise = dispatchSubAgents([task('origin'), task('writer', { paths: ['source.txt'] }),
      task('blocked', { depends_on: ['origin'] })], parent, async (instruction, options) => {
      if (++started === 2) allStarted.resolve();
      if (instruction === 'origin') { await gate.promise; throw stopped(); }
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
      return success('modified candidate', true);
    });
    await allStarted.promise; gate.resolve();
    const report = await reportPromise;
    assert.deepEqual(calls.map(item => item.operation), ['begin_isolation']);
    const writer = report.tasks.find(item => item.id === 'writer');
    assert.equal(writer.stopFailureSourceTaskId, 'origin');
    assert.equal(writer.isolationRecovery.cleanup, 'deferred');
    assert.ok(existsSync(join(retained[0].path, 'recovery-marker')));
    assert.equal(writer.result.mutated, true, 'Retained candidate is not a claimed rollback');
  });
});

test('normal isolated failure still requests prior discard cleanup', async () => {
  await withIsolationFixture(async (calls) => {
    await assert.rejects(runWriteSubAgentIsolated('ordinary', { ...parent, subAgentPaths: ['source.txt'] },
      async () => { throw new Error('ordinary failure'); }), /ordinary failure/);
    assert.deepEqual(calls.map(item => item.operation), ['begin_isolation', 'finish_isolation']);
    assert.equal(calls[1].commit, false);
  });
});

test('stop contexts clone on mark/get and tools/headless preserve nested recovery facts', async () => {
  const context = { sourceTaskId: 'writer', tasks: [{ id: 'writer', title: 'writer', status: 'failed',
    stopFailure: fact(), isolationRecovery: { id: 'retained', path: join(root, 'retained'), workspacePath: root, cleanup: 'deferred' } }] };
  const error = markStopUnconfirmed(new Error('stopped'), fact(), context);
  context.tasks[0].title = 'mutated';
  const copied = getStopFailureContext(error); copied.tasks[0].title = 'external';
  assert.equal(getStopFailureContext(error).tasks[0].title, 'writer');
  const result = await executeTool({ name: 'dispatch_subagents', arguments: { tasks: [] } }, {
    workspacePath: root, dispatchSubAgents: async () => { throw error; } });
  assert.equal(result.stopContext.sourceTaskId, 'writer');
  const controller = new AbortController();
  const events = [];
  const terminal = await executeHeadless({ workspace: root, prompt: 'delegation', allowWrite: false, outputFormat: 'json' },
    { checkpoint: false, signal: controller.signal, onEvent: event => events.push(event),
      run: async () => { controller.abort(); throw error; } });
  assert.equal(terminal.exitCode, 6);
  assert.equal(terminal.payload.stopContext.tasks[0].isolationRecovery.cleanup, 'deferred');
  assert.deepEqual(events.find(item => item.type === 'error').stopContext, terminal.payload.stopContext);
  assert.equal(executionFailureExitCode(error, controller.signal), 6);
});

test('new scheduler/dispatch after stop does not inherit barrier or context', async () => {
  const report = await dispatchReadOnlySubAgents([task('fresh')], parent, async () => success());
  assert.equal(report.toolResult.success, true);
  assert.equal(report.toolResult.stopContext, undefined);
  assert.equal(report.tasks[0].stopFailure, undefined);
});

async function runFixture(mode = 'failure') {
  const fixture = fileURLToPath(new URL('./fixtures/subagent-stop-process.mjs', import.meta.url));
  const before = snapshot();
  const child = spawn(process.execPath, ['--import', 'tsx', fixture, root, mode], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  let stdout = ''; let stderr = ''; let summary;
  child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('message', message => {
    if (message.type === 'ready') child.send({ type: 'interrupt', signal: 'SIGINT' });
    if (message.type === 'done') summary = message;
  });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`fixture timeout ${stderr}`)); }, 60000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve(code); });
  });
  assert.ok(summary, `${stderr}\n${stdout}`); assert.equal(summary.error, null, JSON.stringify(summary.error));
  assert.equal(summary.signalListenersRestored, true);
  if (mode === 'failure') { assert.equal(summary.cleanup.wasAlive, true); assert.equal(summary.cleanup.alive, false); }
  unchanged(before);
  return { summary, code, stdout };
}

test('real parent/child Agent SSE and kill-failure bridge reaches headless exit6 without more tools/models', async () => {
  const { summary, code } = await runFixture();
  assert.equal(code, 6);
  assert.equal(summary.fetchCount, 2, JSON.stringify(summary));
  assert.equal(summary.gitSpawns, 1);
  assert.ok(!summary.invokes.includes('read_file'));
  assert.equal(summary.payload.failureKind, 'stop_unconfirmed');
  assert.equal(summary.payload.stopContext.sourceTaskId, 'reader');
  assert.deepEqual(summary.payload.stopContext.tasks.map(item => [item.id, item.status]), [['reader', 'failed']]);
  assert.equal(summary.payload.stopContext.tasks[0].stopFailure.kind, 'git_stop_unconfirmed');
  assert.equal(summary.events.filter(item => item.type === 'result').length, 1);
  assert.deepEqual(summary.failureobs.fromErrorEvent.stopContext, summary.payload.stopContext);
  assert.ok(summary.subTaskUpdates.some(item => item.id === 'reader' && item.stopFailure));
  console.log(`EVIDENCE real parent+child fetch=${summary.fetchCount}; exit=${code}; context=${JSON.stringify(summary.payload.stopContext)}; IPC/SSE/kill failure explicit fixtures`);
});

test('parent stop reason reaches nested scheduler and retained write isolation before cancellation is downgraded', async () => {
  await withIsolationFixture(async (calls, retained) => {
    const started = deferred();
    const controller = new AbortController();
    const stopReason = markStopUnconfirmed(new Error('ancestor stopped'), fact('ancestor'), {
      sourceTaskId: 'ancestor-leaf', tasks: [{ id: 'ancestor-leaf', title: 'leaf', status: 'failed', stopFailure: fact('ancestor') }],
    });
    const reportPromise = dispatchSubAgents([task('nested-writer', { paths: ['source.txt'] })],
      { ...parent, signal: controller.signal }, async (_instruction, options) => {
        started.resolve();
        await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
        return success('retained', true);
      });
    await started.promise;
    controller.abort(stopReason);
    const report = await reportPromise;
    assert.equal(report.tasks[0].status, 'failed');
    assert.equal(report.tasks[0].stopFailure.operation, 'ancestor');
    assert.equal(report.tasks[0].stopFailureContext.sourceTaskId, 'ancestor-leaf');
    assert.deepEqual(calls.map(item => item.operation), ['begin_isolation']);
    assert.ok(existsSync(join(retained[0].path, 'recovery-marker')));
  });
});

test('two actual stop failures remain distinct in per-task and terminal context', async () => {
  const ready = deferred(); const gate = deferred(); let started = 0;
  const reportPromise = dispatchReadOnlySubAgents([task('a'), task('b')], parent, async instruction => {
    if (++started === 2) ready.resolve();
    await gate.promise;
    throw stopped(instruction);
  });
  await ready.promise; gate.resolve();
  const report = await reportPromise;
  assert.deepEqual(report.tasks.map(item => [item.status, item.stopFailure.operation]), [['failed', 'a'], ['failed', 'b']]);
  assert.equal(report.toolResult.stopContext.tasks.length, 2);
  assert.deepEqual(report.toolResult.stopContext.tasks.map(item => item.stopFailure.operation), ['a', 'b']);
  assert.deepEqual(report.tasks.map(item => item.stopFailureSourceTaskId), ['a', 'b']);
});

test('normal real parent/child offline journey remains successful', async () => {
  const { summary, code } = await runFixture('normal');
  assert.equal(code, 0);
  assert.equal(summary.result.success, true);
  assert.equal(summary.payload.stopContext, undefined);
  assert.ok(summary.invokes.includes('read_file'));
});

process.on('exit', () => console.log(`EVIDENCE retained ${root}; isolation API is explicit local fixture (not native worktree proof); IPC/SSE/kill failure injections are not OS/tree/live-provider evidence`));
