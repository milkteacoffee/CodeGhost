import assert from 'node:assert/strict';
import { test, beforeEach, after } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { installGlobals } from './headless-run.mjs';

const evidence = fileURLToPath(new URL('../../.dgb-local/', import.meta.url));
fs.mkdirSync(evidence, { recursive: true });
const root = fs.mkdtempSync(path.join(evidence, 'batch-read-cache-'));
const originalText = 'FIRST safe file content '.repeat(40) + '\nsecond line\nthird line';
installGlobals(root, true);
window.__CODEGHOST_TEST__ = true;
const original = window.__TAURI_INTERNALS__.invoke;
let reads = 0, probes = 0, snapshotReply, probeError, deniedPath, afterRead, persistOutput = false, failed = false;
const capturedPaths = [];
const wrapped = async (command, args) => {
  if (command === 'persist_tool_output' && persistOutput) {
    const directory = path.join(root, '.test-output');
    fs.mkdirSync(directory, { recursive: true });
    const target = path.join(directory, args.id + '.json');
    fs.writeFileSync(target, args.content);
    return target;
  }
  if (command === 'capture_task_snapshot') {
    probes++;
    capturedPaths.push(args.paths);
    if (probeError) throw probeError;
    if (snapshotReply) return snapshotReply(args);
  }
  if (command === 'read_file') {
    reads++;
    if (args.path === deniedPath) throw Error('EACCES: access revoked');
  }
  const result = await original(command, args);
  if (command === 'read_file' && afterRead) {
    const action = afterRead;
    afterRead = undefined;
    action();
  }
  return result;
};
window.__TAURI_INTERNALS__.invoke = wrapped;
window.__TAURI__.core.invoke = wrapped;
const { readFilesKey, probeReadFiles } = await import('../src/api/batchReadCacheIdentity.ts');
const { ToolResultCache, TOOL_CACHE_TTL_MS } = await import('../src/api/toolResultCache.ts');
const { executeTool } = await import('../src/api/tools.ts');
const { formatToolResult } = await import('../src/api/toolOutput.ts');
const { createSessionFileCache } = await import('../src/api/sessionFileCache.ts');
const { markStopUnconfirmed } = await import('../src/api/executionFailure.ts');
const call = (files = [{ path: 'a.txt' }, { path: 'b.txt' }]) => ({ name: 'read_files', arguments: { files } });
const execute = (cache, tool = call()) => executeTool(tool, { workspacePath: root, toolResultCache: cache });
const snapshot = paths => ({ workspaceIdentity: 'test-workspace',
  files: paths.map(file => ({ path: file, fingerprint: 'sha256:' + 'a'.repeat(64) })) });
const check = (name, run) => test(name, async () => {
  try { await run(); } catch (error) { failed = true; throw error; }
});
beforeEach(() => {
  reads = 0; probes = 0; snapshotReply = undefined; probeError = undefined;
  deniedPath = undefined; afterRead = undefined; persistOutput = false; capturedPaths.length = 0;
  fs.writeFileSync(path.join(root, 'a.txt'), originalText);
  fs.writeFileSync(path.join(root, 'b.txt'), originalText.replaceAll('FIRST', 'OTHER'));
});
after(() => {
  assert.equal(path.dirname(root), path.resolve(evidence));
  if (!failed) fs.rmSync(root, { recursive: true, force: true });
  console.log(JSON.stringify({ fixture: root, retained: failed, nativeHost: process.env.CODEGHOST_NATIVE_EXE,
    realDisk: true, provider: 'synthetic-SSE-only', paidProvider: 'not_run', desktop: 'not_run' }));
});

check('批量键复用生产验证器，保留顺序、重复项、窗口及省略参数，不修改调用方', () => {
  assert.equal(readFilesKey({ name: 'read_file', arguments: { path: 'a.txt' } }), undefined);
  for (const args of [{}, { files: [] }, { files: [{ path: 'a.txt', extra: true }] },
    { files: [{ path: 'a.txt' }], extra: true }, { files: [{ path: 'a.txt', line_count: 0 }] }]) {
    assert.equal(readFilesKey({ name: 'read_files', arguments: args }), undefined);
  }
  const tool = call([{ line_count: 2, path: 'a.txt', start_line: 1 }, { path: 'a.txt', start_line: 3 }]);
  const before = structuredClone(tool);
  const key = readFilesKey(tool);
  assert.equal(key, readFilesKey(call([{ path: 'a.txt', start_line: 1, line_count: 2 },
    { path: 'a.txt', start_line: 3 }])));
  assert.notEqual(key, readFilesKey(call([...tool.arguments.files].reverse())));
  assert.notEqual(readFilesKey(call([{ path: 'a.txt' }])), readFilesKey(call([{ path: 'a.txt', start_line: 1 }])));
  assert.deepEqual(tool, before);
});

check('单次宿主快照只去除完全相同路径，支持原生及明确身份的桥接响应', async () => {
  const tool = call([{ path: 'b.txt' }, { path: 'a.txt' }, { path: 'b.txt', start_line: 2 }]);
  snapshotReply = args => snapshot(args.paths);
  const native = await probeReadFiles(root, tool.arguments);
  assert.deepEqual(capturedPaths, [['b.txt', 'a.txt']]);
  assert.equal(native.workspace, 'test-workspace');
  snapshotReply = args => ({ success: true, data: { cache_workspace_identity: 'test-workspace',
    files: snapshot(args.paths).files.map(entry => ({ ...entry, fingerprint: entry.fingerprint.slice(7) })) } });
  assert.deepEqual(await probeReadFiles(root, tool.arguments), native);
  assert.notDeepEqual(await probeReadFiles(root, call().arguments), native);
});

check('缺失、旧宿主、错误工作区、乱序、残缺或非内容散列身份一律禁用复用', async () => {
  const valid = snapshot(['a.txt', 'b.txt']);
  const malformed = [null, {}, { success: false }, { success: true, data: valid },
    ...[undefined, null, false, 0, 'true'].map(success => ({ ...valid, success })),
    ...[undefined, '', 42, 'x'.repeat(16385)].map(workspaceIdentity => ({ ...valid, workspaceIdentity })),
    ...[undefined, {}, [], valid.files.slice(1), [...valid.files].reverse(),
      [null, valid.files[1]], [{ ...valid.files[0], path: 'other' }, valid.files[1]]].map(files => ({ ...valid, files })),
    ...[undefined, 123, 'missing', 'sha256:' + 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]
      .map(fingerprint => ({ ...valid, files: [{ ...valid.files[0], fingerprint }, valid.files[1]] }))];
  for (const reply of malformed) {
    snapshotReply = () => reply;
    assert.equal(await probeReadFiles(root, call().arguments), undefined, JSON.stringify(reply));
  }
  const before = probes;
  await assert.rejects(probeReadFiles(root, { files: [] }));
  assert.equal(probes, before);
  probeError = Error('transport rejected');
  await assert.rejects(probeReadFiles(root, call().arguments), /transport rejected/);
});

check('当前源码原生宿主逐次核对权限与内容，同批第二次只复用完整成功结果', async () => {
  assert.ok(path.isAbsolute(process.env.CODEGHOST_NATIVE_EXE || ''), '必须显式提供本轮重新构建的原生宿主');
  const cache = new ToolResultCache(root);
  const first = await execute(cache);
  assert.equal(first.success, true);
  assert.equal(first.cache.hit, false);
  first.result.files[0].result = 'mutated UI copy';
  const second = await execute(cache);
  assert.equal(second.cache.hit, true);
  assert.equal(second.result.files[0].result, originalText);
  assert.equal(reads, 2);
  assert.equal(probes, 3);
  assert.equal(cache.getStats().hits, 1);
});

check('重复路径仍按窗口与顺序返回，交换顺序或窗口必须重新执行', async () => {
  const cache = new ToolResultCache(root);
  const tool = call([{ path: 'a.txt', start_line: 2, line_count: 1 }, { path: 'a.txt', start_line: 3 }]);
  const first = await execute(cache, tool);
  assert.equal(first.success, true);
  assert.deepEqual(capturedPaths, [['a.txt'], ['a.txt']]);
  assert.match(JSON.stringify(first.result.files[0].result), /second line/);
  assert.match(JSON.stringify(first.result.files[1].result), /third line/);
  assert.equal((await execute(cache, tool)).cache.hit, true);
  assert.equal((await execute(cache, call([...tool.arguments.files].reverse()))).cache.hit, false);
  assert.equal((await execute(cache, call([{ path: 'a.txt', start_line: 1 }]))).cache.hit, false);
  assert.equal(reads, 5);
});

check('同mtime同size修改、工作区身份变化及读取期间漂移不能复用旧正文', async () => {
  const cache = new ToolResultCache(root);
  await execute(cache);
  const file = path.join(root, 'b.txt');
  const stat = fs.statSync(file);
  fs.writeFileSync(file, originalText.replaceAll('FIRST', 'FRESH'));
  fs.utimesSync(file, stat.atime, stat.mtime);
  const next = await execute(cache);
  assert.equal(next.cache.hit, false);
  assert.match(next.result.files[1].result, /FRESH/);
  snapshotReply = args => ({ ...snapshot(args.paths), workspaceIdentity: 'different-workspace' });
  assert.equal((await execute(cache)).cache.hit, false);
  snapshotReply = undefined;
  const drifting = new ToolResultCache(root);
  afterRead = () => fs.writeFileSync(path.join(root, 'a.txt'), 'changed while reading');
  await execute(drifting);
  assert.equal(drifting.getStats().entries, 0);
});

check('撤销授权、文件删除、目录和越界保留逐项错误，绝不缓存部分成功批次', async () => {
  const cache = new ToolResultCache(root);
  await execute(cache);
  probeError = Error('EACCES: revoked probe'); deniedPath = 'a.txt';
  const denied = await execute(cache);
  assert.equal(denied.cache, undefined);
  assert.equal(denied.success, false);
  assert.match(denied.result.files[0].error, /revoked/);
  assert.equal(denied.result.files[0].result, undefined);
  assert.equal(denied.result.files[1].success, true);
  probeError = undefined; deniedPath = undefined;
  fs.unlinkSync(path.join(root, 'a.txt'));
  const missing = await execute(cache);
  assert.equal(missing.success, false);
  assert.equal(missing.result.succeeded, 1);
  assert.equal(cache.getStats().entries, 0);
  const invalid = await execute(cache, call([{ path: '.' }, { path: '../outside' }, { path: 'b.txt' }]));
  assert.equal(invalid.result.failed, 2);
  assert.equal(invalid.result.files[2].success, true);
  assert.equal(cache.getStats().entries, 0);
});

check('开关关闭与宿主不支持不产生假命中，错误参数不探针或读取', async () => {
  const disabled = new ToolResultCache(root, undefined, undefined, { enabled: false, freshEnabled: true });
  await execute(disabled); await execute(disabled);
  assert.equal(reads, 4); assert.equal(probes, 0);
  const legacy = new ToolResultCache(root);
  snapshotReply = () => ({ success: true, data: { files: [] } });
  await execute(legacy); await execute(legacy);
  assert.equal(legacy.getStats().entries, 0);
  assert.equal(reads, 8);
  const before = { reads, probes };
  const bad = await execute(legacy, call([{ path: 'a.txt', line_count: 0 }]));
  assert.equal(bad.success, false);
  assert.deepEqual({ reads, probes }, before);
  await executeTool(call(), { workspacePath: root, toolResultCache: new ToolResultCache(root + '-other') });
  assert.equal(reads, before.reads + 2); assert.equal(probes, before.probes);
});

check('TTL过期必须重读，跨轮只传完整观察而不传模型引用所有权', async () => {
  let time = 10;
  const sessions = createSessionFileCache(() => time);
  const lease = sessions.begin('test-session', root, true);
  const cache = new ToolResultCache(root, undefined, () => time);
  const first = await execute(cache);
  const firstBody = cache.modelContent(first, await formatToolResult(first, call(), 14000), []);
  lease.finish(cache.readEntries());
  const nextLease = sessions.begin('test-session', root, true);
  const nextCache = new ToolResultCache(root, undefined, () => time, { readEntries: nextLease.entries });
  const next = await execute(nextCache);
  assert.equal(next.cache.hit, true);
  const nextBody = nextCache.modelContent(next, await formatToolResult(next, call(), 14000), []);
  assert.ok(!nextBody.includes('cache_reference'));
  assert.ok(nextBody.includes('FIRST'));
  assert.equal(nextCache.visibleOutputs([{ role: 'assistant', toolExchange: [{ content: firstBody }] }]).length, 0);
  time += TOOL_CACHE_TTL_MS;
  assert.equal((await execute(nextCache)).cache.hit, false);
  assert.equal(reads, 4);
  nextLease.finish([]);
});

check('写入或在途失效后不得复用旧批次', async () => {
  const cache = new ToolResultCache(root);
  await execute(cache);
  await executeTool({ name: 'write_file', arguments: { path: 'a.txt', content: 'written new file' } },
    { workspacePath: root, toolResultCache: cache });
  assert.equal(cache.getStats().entries, 0);
  const result = await execute(cache);
  assert.equal(result.cache.hit, false);
  assert.equal(result.result.files[0].result, 'written new file');
  cache.clear(); afterRead = () => cache.clear();
  await execute(cache);
  assert.equal(cache.getStats().entries, 0);
});

check('引用只能依赖仍可见的完整来源，来源移除后完整恢复并计量', async () => {
  const cache = new ToolResultCache(root);
  const first = await execute(cache);
  const source = { call: { id: 'batch-source', ...call() }, content: cache.modelContent(first, await formatToolResult(first, call(), 14000), []) };
  cache.rememberExchange(source, first);
  const sourceMessage = { role: 'assistant', content: '', toolExchange: [source] };
  const next = await execute(cache);
  const item = { call: { id: 'batch-reference', ...call() }, content: cache.modelContent(next, await formatToolResult(next, call(), 14000),
    cache.visibleOutputs([sourceMessage])) };
  assert.ok(item.content.includes('cache_reference'));
  cache.rememberExchange(item, next);
  const message = { role: 'assistant', content: '', toolExchange: [item] };
  const referencedTokens = cache.estimateContext([sourceMessage, message]);
  cache.restoreContext([message]);
  assert.equal(item.content, source.content);
  cache.compressContext([message]);
  assert.equal(item.content, source.content);
  assert.ok(cache.estimateContext([message, sourceMessage]) > referencedTokens);
  cache.compressContext([sourceMessage, message]);
  assert.ok(item.content.includes('cache_reference'));
  const restored = cache.modelContent(await execute(cache), await formatToolResult(next, call(), 14000), []);
  assert.ok(restored.includes('FIRST')); assert.ok(!restored.includes('cache_reference'));
});

check('显式落盘IPC夹具：超长批次保留next_read，不引用不同的持久化输出标识', async () => {
  persistOutput = true;
  fs.writeFileSync(path.join(root, 'a.txt'), 'a'.repeat(20000));
  fs.writeFileSync(path.join(root, 'b.txt'), 'b'.repeat(20000));
  const cache = new ToolResultCache(root);
  const first = await execute(cache);
  const full = cache.modelContent(first, await formatToolResult(first, call(), 14000), []);
  const next = await execute(cache);
  const repeated = cache.modelContent(next, await formatToolResult(next, call(), 14000), [full]);
  assert.equal(next.cache.hit, true);
  assert.match(full, /read_tool_output/); assert.match(repeated, /read_tool_output/);
  assert.notEqual(full, repeated); assert.ok(!repeated.includes('cache_reference'));
  assert.equal(next.result.files[0].result.next_read.path, 'a.txt');
  const outputs = fs.readdirSync(path.join(root, '.test-output'));
  assert.equal(outputs.length, 2);
  for (const output of outputs) {
    const saved = JSON.parse(fs.readFileSync(path.join(root, '.test-output', output), 'utf8'));
    assert.equal(saved.files[0].result.rows[0].text.length, 12000);
    assert.equal(saved.files[1].result.next_read.path, 'b.txt');
  }
});

check('预取消、探针期间取消和停止未确认均不得执行回调或返回缓存成功', async () => {
  const cache = new ToolResultCache(root);
  const controller = new AbortController(); controller.abort();
  let executions = 0;
  const run = async () => { executions++; return { success: true, result: 'unexpected' }; };
  await assert.rejects(cache.execute(call(), controller.signal, run));
  const during = new AbortController();
  snapshotReply = args => { during.abort(); return snapshot(args.paths); };
  await assert.rejects(cache.execute(call(), during.signal, run));
  assert.equal(executions, 0); assert.equal(reads, 0);
  const fact = { kind: 'git_stop_unconfirmed', operation: 'probe', cleanup_timeout_ms: 2000,
    process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false };
  snapshotReply = undefined; probeError = markStopUnconfirmed(Error('probe stop unconfirmed'), fact);
  const stopped = await execute(cache);
  assert.equal(stopped.success, false); assert.deepEqual(stopped.stopFailure, fact);
  probeError = undefined; snapshotReply = args => snapshot(args.paths);
  const aborted = new AbortController();
  const failure = { success: false, stopFailure: fact, error: 'executor stop unconfirmed' };
  assert.equal(await cache.execute(call(), aborted.signal, async () => { aborted.abort(); return failure; }), failure);
  assert.equal(cache.getStats().entries, 0);
});

for (const protocol of ['openai', 'anthropic', 'responses', 'deny-after-warm']) {
  check(`实际Agent循环 ${protocol}：批量复用不绕过协议与逐文件授权`, () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL(
      './fixtures/batch-read-cache-agent-process.mjs', import.meta.url)), root, protocol],
    { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const report = JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.equal(report.first.reads, 2); assert.equal(report.first.probes, 3);
    assert.equal(report.first.requests, 3); assert.deepEqual(report.first.hits, [false, true]);
    assert.equal(report.first.hasFull, true); assert.equal(report.first.hasReference, true);
    if (protocol === 'deny-after-warm') {
      assert.equal(report.denied.reads, 0); assert.equal(report.denied.probes, 0);
      assert.deepEqual(report.denied.successes, [false, false]);
      assert.equal(report.denied.hasFull, false);
    }
  });
}
