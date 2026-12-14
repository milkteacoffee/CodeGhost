import assert from 'node:assert/strict';
import { test, afterEach, after } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { installGlobals } from './headless-run.mjs';
import { createLocalReadController, localReadController, LocalReadWaitError, isControlledLocalRead,
  LOCAL_READ_TIMEOUT_MS, LOCAL_READ_CONCURRENCY, LOCAL_READ_QUEUE_LIMIT } from '../src/api/localReadControl.ts';

const evidence = fileURLToPath(new URL('../../.dgb-local/', import.meta.url));
const root = fs.mkdtempSync(path.join(evidence, 'local-read-control-'));
fs.writeFileSync(path.join(root, 'sample.txt'), 'independent local read fixture\nsecond line');
installGlobals(root, true);
window.__CODEGHOST_TEST__ = true;
const original = window.__TAURI_INTERNALS__.invoke;
const { executeTool } = await import('../src/api/tools.ts');
const { ToolResultCache } = await import('../src/api/toolResultCache.ts');
const readCall = { name: 'read_file', arguments: { path: 'sample.txt' } };
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const drainReads = async () => {
  const expires = performance.now() + 1500;
  while (localReadController.getSnapshot().pending && performance.now() < expires) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.deepEqual(localReadController.getSnapshot(), { pending: 0, queued: 0 });
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
};
const snapshot = args => ({ workspaceIdentity: root,
  files: args.paths.map(filename => ({ path: filename, fingerprint: 'sha256:' + createHash('sha256')
    .update(fs.readFileSync(path.join(root, filename))).digest('hex') })) });
const bridge = handler => {
  const invoke = async (command, args) => handler(command, args);
  window.__TAURI_INTERNALS__.invoke = invoke;
  window.__TAURI__.core.invoke = invoke;
};
afterEach(async () => {
  bridge(original);
  await drainReads();
});
after(() => {
  const resolved = fs.realpathSync(root), parent = fs.realpathSync(evidence);
  assert.equal(path.dirname(resolved), parent);
  assert.match(path.basename(resolved), /^local-read-control-[a-zA-Z0-9]+$/);
  fs.rmSync(resolved, { recursive: true });
});

test('只允许明确的本地读取工具，不把写入、命令、进程和外部工具纳入提前返回', () => {
  assert.equal(LOCAL_READ_TIMEOUT_MS, 30000);
  assert.equal(LOCAL_READ_CONCURRENCY, 4);
  assert.equal(LOCAL_READ_QUEUE_LIMIT, 16);
  for (const name of ['read_file', 'read_files', 'list_dir', 'list_project_files', 'search_files',
    'search_content', 'read_tool_output']) {
    assert(isControlledLocalRead(name), name);
  }
  for (const name of ['write_file', 'replace_text', 'delete_file', 'exec_command', 'start_process',
    'git_status', 'git_push', 'mcp_call_tool', 'dispatch_subagents', 'generate_image', 'web_search',
    'find_references', 'language_definition', 'search_code', 'search_symbols', 'project_overview',
    'call_hierarchy', 'unknown']) assert(!isControlledLocalRead(name), name);
});

test('等待配置拒绝无效边界，默认值不需要用户配置', () => {
  for (const options of [{ timeoutMs: 0 }, { timeoutMs: NaN }, { timeoutMs: 1.2 },
    { maxPending: 0 }, { maxPending: Infinity }, { maxQueued: -1 }, { maxQueued: 0.5 }]) {
    assert.throws(() => createLocalReadController(options), /有效整数/);
  }
  assert.deepEqual(createLocalReadController().getSnapshot(), { pending: 0, queued: 0 });
});

test('成功、同步异常和异步异常释放槽位，保持原值和错误身份', async () => {
  const control = createLocalReadController({ maxPending: 1 });
  const value = { sample: true }, failure = Error('independent read failure');
  assert.equal(await control.run(async signal => { assert(!signal.aborted); return value; }), value);
  await assert.rejects(control.run(() => { throw failure; }), error => error === failure);
  await assert.rejects(control.run(async () => { throw failure; }), error => error === failure);
  assert.deepEqual(control.getSnapshot(), { pending: 0, queued: 0 });
});

test('预先停止和原生调用前停止均零读取，保留自定义停止原因', async () => {
  const control = createLocalReadController(), first = new AbortController(), second = new AbortController();
  const reason = Error('user stopped local read');
  let calls = 0;
  first.abort(reason);
  await assert.rejects(control.run(async () => { calls++; }, first.signal), error => error === reason);
  const pending = control.run(async () => { calls++; }, second.signal);
  second.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await pause();
  assert.equal(calls, 0);
  assert.deepEqual(control.getSnapshot(), { pending: 0, queued: 0 });
});

test('读取仍未返回时立即停止等待，但直到真实落定才释放在途槽位', async () => {
  const control = createLocalReadController({ maxPending: 1 }), hold = deferred(), entered = deferred();
  const parent = new AbortController();
  const pending = control.run(async () => { entered.resolve(); return hold.promise; }, parent.signal);
  await entered.promise;
  parent.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(control.getSnapshot(), { pending: 1, queued: 0 });
  hold.resolve('late content must not be accepted');
  await pause();
  assert.deepEqual(control.getSnapshot(), { pending: 0, queued: 0 });
});

test('迟到原生错误被接住，不产生未处理拒绝，也不阻止后续读取', async () => {
  const control = createLocalReadController({ maxPending: 1 }), hold = deferred(), parent = new AbortController();
  const pending = control.run(() => hold.promise, parent.signal);
  await pause();
  parent.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  hold.reject(Error('late native failure'));
  await pause();
  assert.equal(await control.run(async () => 'next read'), 'next read');
});

test('超时可见且不采信迟到成功，不自动重试底层读取', async () => {
  const control = createLocalReadController({ timeoutMs: 20, maxPending: 1 }), hold = deferred();
  let calls = 0, operationSignal;
  const pending = control.run(signal => { calls++; operationSignal = signal; return hold.promise; });
  await assert.rejects(pending, error => error instanceof LocalReadWaitError && /LOCAL_READ_TIMEOUT/.test(error.message)
    && /不代表文件不存在或已读完/.test(error.message));
  assert(operationSignal.aborted);
  assert.equal(calls, 1);
  assert.deepEqual(control.getSnapshot(), { pending: 1, queued: 0 });
  hold.resolve('obsolete success');
  await pause();
  assert.deepEqual(control.getSnapshot(), { pending: 0, queued: 0 });
});

test('共享并发上限与FIFO排队生效，已停止的在途读取不提前让后继越界', async () => {
  const control = createLocalReadController({ maxPending: 1 }), hold = deferred(), parent = new AbortController();
  const starts = [];
  const first = control.run(() => { starts.push(1); return hold.promise; }, parent.signal);
  const second = control.run(async () => { starts.push(2); return 'second'; });
  const third = control.run(async () => { starts.push(3); return 'third'; });
  await pause();
  assert.deepEqual(starts, [1]);
  assert.deepEqual(control.getSnapshot(), { pending: 1, queued: 2 });
  parent.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual(starts, [1]);
  hold.resolve('finished');
  assert.deepEqual(await Promise.all([second, third]), ['second', 'third']);
  assert.deepEqual(starts, [1, 2, 3]);
});

test('排队时停止立即移除且不启动原生读取，其他队列继续正常执行', async () => {
  const control = createLocalReadController({ maxPending: 1 }), hold = deferred(), parent = new AbortController();
  const first = control.run(() => hold.promise);
  let skipped = 0;
  const second = control.run(async () => { skipped++; }, parent.signal);
  const third = control.run(async () => 'third');
  parent.abort();
  await assert.rejects(second, { name: 'AbortError' });
  assert.deepEqual(control.getSnapshot(), { pending: 1, queued: 1 });
  hold.resolve('first');
  assert.equal(await first, 'first');
  assert.equal(await third, 'third');
  assert.equal(skipped, 0);
});

test('排队也消耗同一总时限，不为排队任务重新开始计时或偷偷执行', async () => {
  const control = createLocalReadController({ timeoutMs: 20, maxPending: 1 }), hold = deferred();
  let queuedStarts = 0;
  const first = control.run(() => hold.promise).catch(error => error);
  const queued = control.run(async () => { queuedStarts++; });
  await assert.rejects(queued, /LOCAL_READ_TIMEOUT/);
  assert(await first instanceof LocalReadWaitError);
  assert.deepEqual(control.getSnapshot(), { pending: 1, queued: 0 });
  hold.resolve();
  await pause();
  assert.equal(queuedStarts, 0);
});

test('队列满时失败关闭，零排队模式也不突破并发数', async () => {
  for (const maxQueued of [0, 1]) {
    const control = createLocalReadController({ maxPending: 1, maxQueued }), hold = deferred();
    const first = control.run(() => hold.promise);
    const queued = maxQueued ? control.run(async () => 'queued') : undefined;
    let overflowStarts = 0;
    await assert.rejects(control.run(async () => { overflowStarts++; }), /LOCAL_READ_BUSY/);
    hold.resolve('first');
    assert.equal(await first, 'first');
    if (queued) assert.equal(await queued, 'queued');
    assert.equal(overflowStarts, 0);
    assert.deepEqual(control.getSnapshot(), { pending: 0, queued: 0 });
  }
});

for (const phase of ['read_file', 'before-probe', 'after-probe', 'batch-read']) {
  test(`生产工具${phase}挂起时停止先返回，迟到内容不入缓存`, { timeout: 3000 }, async context => {
    const hold = deferred(), entered = deferred(), parent = new AbortController();
    let probes = 0, reads = 0;
    bridge(async (command, args) => {
      if (command === 'capture_task_snapshot') {
        probes++;
        if (phase === 'before-probe' && probes === 1 || phase === 'after-probe' && probes === 2) {
          entered.resolve(); await hold.promise;
        }
        return snapshot(args);
      }
      if (command === 'read_file') {
        reads++;
        if (phase === 'read_file' || phase === 'batch-read') { entered.resolve(); await hold.promise; }
      }
      return original(command, args);
    });
    const cache = new ToolResultCache(root);
    const tool = phase === 'batch-read' ? { name: 'read_files', arguments: { files: [{ path: 'sample.txt' }, { path: 'sample.txt' }] } } : readCall;
    const pending = executeTool(tool, { workspacePath: root, signal: parent.signal, toolResultCache: cache });
    await entered.promise;
    const started = performance.now();
    parent.abort();
    try {
      await assert.rejects(pending, { name: 'AbortError' });
      const elapsedMs = performance.now() - started;
      assert(elapsedMs < 200);
      context.diagnostic(JSON.stringify({ phase, stopWaitMs: elapsedMs, nativeStillPending: true }));
      assert.equal(localReadController.getSnapshot().pending, 1);
      assert.equal(cache.getStats().entries, 0);
      if (phase === 'before-probe') assert.equal(reads, 0);
    } finally { hold.resolve(); }
    await drainReads();
    assert.equal(cache.getStats().entries, 0);
    cache.dispose();
  });
}

test('生产工具总时限返回明确失败，迟到成功不会覆盖失败结果', async context => {
  const hold = deferred(), entered = deferred();
  bridge(async (command, args) => {
    if (command === 'read_file') { entered.resolve(); await hold.promise; }
    return original(command, args);
  });
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = executeTool(readCall, { workspacePath: root });
  await entered.promise;
  context.mock.timers.tick(LOCAL_READ_TIMEOUT_MS);
  const result = await pending;
  assert.equal(result.success, false);
  assert.match(result.error, /LOCAL_READ_TIMEOUT/);
  assert.equal(result.result, undefined);
  assert.equal(localReadController.getSnapshot().pending, 1);
  context.mock.timers.reset();
  hold.resolve();
  await pause();
  assert.equal(result.success, false);
});

test('项目清单原生等待不提前释放槽位，文件搜索停止后不再发起下一阶段', async () => {
  for (const commandName of ['list_project_files', 'get_cwd']) {
    const hold = deferred(), entered = deferred(), parent = new AbortController();
    let searches = 0;
    bridge(async (command, args) => {
      if (command === commandName) { entered.resolve(); await hold.promise; }
      if (command === 'search_files') searches++;
      if (command === 'list_project_files') return { files: [], total: 0, next_offset: null, snapshot: 'a'.repeat(64) };
      return original(command, args);
    });
    const tool = commandName === 'get_cwd' ? { name: 'search_files', arguments: { query: 'sample' } }
      : { name: 'list_project_files', arguments: {} };
    const pending = executeTool(tool, { workspacePath: root, signal: parent.signal });
    await entered.promise;
    parent.abort();
    try {
      await assert.rejects(pending, { name: 'AbortError' });
      assert.equal(localReadController.getSnapshot().pending, 1);
    } finally { hold.resolve(); }
    await drainReads();
    assert.equal(searches, 0);
  }
});

test('批量停止后先返回，但最后一个在途文件未落定时仍保留整批槽位', async () => {
  const first = deferred(), last = deferred(), entered = deferred(), parent = new AbortController();
  let reads = 0;
  bridge(async (command, args) => {
    if (command === 'read_file') {
      reads++;
      if (reads === 2) entered.resolve();
      await (reads === 1 ? first.promise : last.promise);
    }
    return original(command, args);
  });
  const pending = executeTool({ name: 'read_files', arguments: { files: [{ path: 'sample.txt' }, { path: 'sample.txt' }] } },
    { workspacePath: root, signal: parent.signal });
  await entered.promise;
  parent.abort();
  try {
    await assert.rejects(pending, { name: 'AbortError' });
    first.resolve();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(localReadController.getSnapshot().pending, 1);
    assert.equal(reads, 2);
  } finally { first.resolve(); last.resolve(); }
  await drainReads();
});

test('生产读取队列有界，满载返回工具失败且停止后不启动排队IPC', async () => {
  const hold = deferred(), reached = deferred();
  let reads = 0;
  bridge(async (command, args) => {
    if (command === 'read_file') { if (++reads === LOCAL_READ_CONCURRENCY) reached.resolve(); await hold.promise; }
    return original(command, args);
  });
  const parents = Array.from({ length: LOCAL_READ_CONCURRENCY + LOCAL_READ_QUEUE_LIMIT }, () => new AbortController());
  const pending = parents.map(parent => executeTool(readCall, { workspacePath: root, signal: parent.signal }).catch(error => error));
  await reached.promise;
  try {
    const overflow = await executeTool(readCall, { workspacePath: root });
    assert.equal(overflow.success, false);
    assert.match(overflow.error, /LOCAL_READ_BUSY/);
    assert.equal(reads, LOCAL_READ_CONCURRENCY);
    parents.forEach(parent => parent.abort());
    const stopped = await Promise.all(pending);
    assert(stopped.every(error => error.name === 'AbortError'));
    assert.deepEqual(localReadController.getSnapshot(), { pending: LOCAL_READ_CONCURRENCY, queued: 0 });
  } finally { parents.forEach(parent => parent.abort()); hold.resolve(); }
  await pause();
  assert.equal(reads, LOCAL_READ_CONCURRENCY);
});

test('写入仍等待真实回执，不因本地读取改进提前报告停止成功', async () => {
  const hold = deferred(), entered = deferred(), parent = new AbortController();
  let cancellations = 0;
  bridge(async (command, args) => {
    if (command === 'write_file') { entered.resolve(); await hold.promise; return { success: false, error: 'fixture write cancelled' }; }
    if (command === 'cancel_command') { cancellations++; return; }
    return original(command, args);
  });
  const pending = executeTool({ name: 'write_file', arguments: { path: 'never-created.txt', content: 'not written' } },
    { workspacePath: root, signal: parent.signal }).then(result => {
      assert.equal(result.success, false);
      assert(!String(result.error).includes('LOCAL_READ_TIMEOUT'));
      return 'confirmed-failure';
    }, () => 'rejected');
  await entered.promise;
  parent.abort();
  const outcome = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('waiting-for-receipt'), 40))]);
  hold.resolve();
  assert.equal(outcome, 'waiting-for-receipt');
  assert.equal(await pending, 'confirmed-failure');
  assert.equal(cancellations, 1);
  assert(!fs.existsSync(path.join(root, 'never-created.txt')));
});

for (const protocol of ['openai', 'anthropic', 'responses']) {
  test(`生产Agent ${protocol} 在读取未返回时停止，不追加模型请求`, context => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL(
      './fixtures/local-read-stop-agent-process.mjs', import.meta.url)), root, protocol], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), windowsHide: true, timeout: 20000,
      encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    const report = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(report.protocol, protocol);
    assert.equal(report.stoppedBeforeNativeReturn, true);
    assert.equal(report.providerRequests, 1);
    assert.equal(report.successfulToolResults, 0);
    context.diagnostic(JSON.stringify(report));
  });
}
