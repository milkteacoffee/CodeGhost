import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';

const workspace = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-query-gap-unit-'));
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const { ToolResultCache, TOOL_CACHE_TTL_MS } = await import('../src/api/toolResultCache.ts');
const { splitIndexOutput } = await import('../src/api/indexOutputProtocol.ts');
const references = { name: 'find_references', arguments: { symbol: 'alpha', max_results: 20 } };
const branches = { name: 'git_list_branches', arguments: { repo_path: '.', limit: 20 } };
const create = (options = {}, clock) => new ToolResultCache(workspace, async () => {
  throw new Error('Real-time queries must not use file probes');
}, clock, { enabled: false, freshEnabled: true, ...options });
const page = (stamp = 100) => ({ success: true, result: {
  items: Array.from({ length: 20 }, (_, index) => ({ relative_path: 'src/main.ts', line: index + 1,
    column: 1, preview: 'alpha();', preview_omitted_chars: 0, is_definition: index === 0, confidence: 'syntactic' })),
  total: 25, omitted: 5, note: 'Syntax only; cannot prove lexical scope.',
  fallback_reason: 'No exact path/line/column; semantic location is unknown.',
  index: { workspace_path: workspace, files: 1, last_updated_ms: stamp, snapshot_revision: 7,
    scan: { unreadable: 0 }, warnings: [], future_field: { retained: true } },
} });
const branchReport = () => ({ success: true, result: {
  branches: Array.from({ length: 20 }, (_, index) => ({ name: 'fixture-' + index, current: index === 0,
    remote: false, upstream: '', last_commit: 'actual fixture identity' })),
  summary: { limit: 20, total_count: 25, returned_count: 20, omitted_count: 5, truncated: true },
  scope: 'Local and cached remote refs only; no fetch and not server freshness.',
} });
const encode = (cache, result, visible = [], budget = 14000) => cache.modelContent(result,
  JSON.stringify({ success: result.success, result: result.result }), visible, budget);
const run = (cache, call = references, result = page(), signal) => cache.execute(call, signal,
  async () => structuredClone(result));
const rebuild = (wire, source) => ({ ...(wire.stable_body ?? JSON.parse(source).stable_body), index: wire.latest_index });

after(() => {
  assert.equal(path.dirname(workspace), path.resolve(tmpdir()));
  fs.rmSync(workspace, { recursive: true, force: true });
});

test('词法引用重复查询复用正文但逐次完整保留最新index和降级原因', async () => {
  const cache = create(); let queries = 0;
  const query = stamp => cache.execute(references, undefined, async () => { queries++; return page(stamp); });
  const first = await query(100); const source = encode(cache, first);
  const second = await query(200); const wire = JSON.parse(encode(cache, second, [source]));
  assert.equal(queries, 2);
  assert.equal(first.cache?.hit, false);
  assert.equal(second.cache?.mode, 'index_body');
  assert.equal(second.cache?.hit, true);
  assert.equal(wire.body_reference, first.cache.reference);
  assert.equal(wire.latest_index.last_updated_ms, 200);
  assert.deepEqual(rebuild(wire, source), second.result);
  assert.equal(JSON.parse(source).stable_body.fallback_reason, page().result.fallback_reason);
  assert.equal(cache.getStats().hits, 0);
  assert.equal(cache.getStats().freshChecks, 2);
});

test('Git分支清单重复回灌保留完整省略合同，每次仍执行宿主', async () => {
  const cache = create(); let queries = 0;
  const query = () => cache.execute(branches, undefined, async () => { queries++; return branchReport(); });
  const first = await query(); const source = encode(cache, first);
  const second = await query(); const wire = JSON.parse(encode(cache, second, [source]));
  assert.equal(queries, 2);
  assert.equal(first.cache?.hit, false);
  assert.equal(second.cache?.mode, 'fresh_query');
  assert.equal(wire.cache_reference, first.cache.reference);
  assert.match(source, /omitted_count/);
  assert.match(source, /no fetch/);
});

test('symbol大小写、窗口、默认和显式参数隔离；键顺序不改变调用', async () => {
  const cache = create(); const original = structuredClone(references);
  await run(cache);
  const reordered = { name: references.name, arguments: { max_results: 20, symbol: 'alpha' } };
  assert.equal((await run(cache, reordered)).cache?.hit, true);
  for (const args of [{ symbol: 'Alpha', max_results: 20 }, { symbol: 'alpha', max_results: 21 }, { symbol: 'alpha' }]) {
    assert.equal((await run(cache, { name: references.name, arguments: args })).cache?.hit, false);
  }
  assert.deepEqual(references, original);
  const branchCache = create(); await run(branchCache, branches, branchReport());
  for (const args of [{ repo_path: 'nested', limit: 20 }, { repo_path: '.', limit: 21 }, { repo_path: '.' }, {}]) {
    assert.equal((await run(branchCache, { name: branches.name, arguments: args }, branchReport())).cache?.hit, false);
  }
});

test('最小和最大合法窗口可进入回灌但不合并', async () => {
  for (const [call, result, max] of [[references, page(), 500], [branches, branchReport(), 2000]]) {
    const cache = create();
    for (const limit of [1, max]) {
      const field = call.name === references.name ? 'max_results' : 'limit';
      const query = { ...call, arguments: { ...call.arguments, [field]: limit } };
      assert.equal((await run(cache, query, result)).cache?.hit, false);
      assert.equal((await run(cache, query, result)).cache?.hit, true);
    }
  }
});

test('精确位置和部分位置参数不进入词法复用，继续交由原执行器处理', async () => {
  for (const positioned of [{ path: 'src/main.ts' }, { line: 1 }, { column: 1 },
    { path: 'src/main.ts', line: 1, column: 1 }]) {
    const cache = create(); let calls = 0;
    const query = { ...references, arguments: { ...references.arguments, ...positioned } };
    for (let count = 0; count < 2; count++) {
      const result = await cache.execute(query, undefined, async () => { calls++; return page(); });
      assert.equal(result.cache, undefined);
    }
    assert.equal(calls, 2); assert.equal(cache.getStats().freshChecks, 0);
  }
});

test('非法参数、未知字段和原型工具名不启用新回灌入口', async () => {
  const invalid = [
    ...[{ symbol: '' }, { symbol: '  ' }, { symbol: 3 }, { symbol: 'x'.repeat(4097) },
      { symbol: 'alpha', max_results: 0 }, { symbol: 'alpha', max_results: 501 },
      { symbol: 'alpha', max_results: 1.5 }, { symbol: 'alpha', extra: true }]
      .map(arguments_ => ({ name: references.name, arguments: arguments_ })),
    ...[{ repo_path: 3 }, { repo_path: '' }, { repo_path: 'x'.repeat(4097) }, { limit: 0 }, { limit: 2001 },
      { limit: 1.5 }, { extra: true }].map(arguments_ => ({ name: branches.name, arguments: arguments_ })),
    { name: '__proto__', arguments: {} }, { name: 'constructor', arguments: {} },
  ];
  for (const call of invalid) {
    const cache = create();
    assert.equal((await run(cache, call)).cache, undefined);
    assert.equal(cache.getStats().freshChecks, 0);
  }
});

test('没有index的语义LSP结果绝不套用词法分页或缓存', async () => {
  const semantic = { success: true, result: { items: [], confidence: 'semantic', returned: 0,
    total: null, omitted: 0, more_possible: true, note: 'LSP total unknown' } };
  const cache = create(); const first = await run(cache); assert.ok(first.cache);
  for (let count = 0; count < 2; count++) {
    const result = await run(cache, references, semantic);
    assert.equal(result.cache, undefined);
    assert.equal(splitIndexOutput(references.name, result), undefined);
    assert.equal(cache.getStats().entries, 0);
  }
});

test('引用页未知字段、错误降级原因和缺失统计原样降级，不沿用旧成功来源', async () => {
  const malformed = [result => delete result.result.fallback_reason,
    result => result.result.fallback_reason = 7, result => result.result.extra = 'future body field',
    result => delete result.result.index, result => result.result.omitted = 9,
    result => result.result.index.last_updated_ms = NaN];
  for (const mutate of malformed) {
    const cache = create(); await run(cache);
    const value = page(); mutate(value);
    assert.equal(splitIndexOutput(references.name, value), undefined);
    assert.equal((await run(cache, references, value)).cache, undefined);
    assert.equal(cache.getStats().entries, 0);
  }
});

test('引用正文/置信度/降级原因/省略说明变化必须生成新来源', async () => {
  for (const mutate of [result => result.result.items[0].preview = 'changed alpha();',
    result => result.result.items[0].confidence = 'textual', result => result.result.fallback_reason = 'LSP unavailable',
    result => result.result.note = 'new safety caveat', result => { result.result.total++; result.result.omitted++; }]) {
    const cache = create(); const first = await run(cache); const source = encode(cache, first);
    const next = page(200); mutate(next);
    const result = await run(cache, references, next); const wire = JSON.parse(encode(cache, result, [source]));
    assert.equal(result.cache?.hit, false);
    assert.notEqual(result.cache.reference, first.cache.reference);
    assert.ok(wire.stable_body); assert.deepEqual(rebuild(wire), next.result);
  }
});

test('分支当前标记、上游、提交、远程身份、范围及省略统计均参与完整比较', async () => {
  for (const mutate of [result => result.result.branches[0].current = false,
    result => result.result.branches[0].upstream = 'origin/fixture-0',
    result => result.result.branches[0].last_commit = 'new identity',
    result => result.result.branches[0].remote = true, result => result.result.scope = 'new boundary',
    result => { result.result.summary.total_count++; result.result.summary.omitted_count++; }]) {
    const cache = create(); const first = await run(cache, branches, branchReport());
    const next = branchReport(); mutate(next);
    const result = await run(cache, branches, next);
    assert.equal(result.cache?.hit, false);
    assert.notEqual(result.cache.reference, first.cache.reference);
    assert.deepEqual(result.result, next.result);
  }
});

test('来源丢失、截断、跨loop或另一工具来源时回灌完整当前引用页', async () => {
  const cache = create(); const first = await run(cache); const source = encode(cache, first);
  const second = await run(cache, references, page(200));
  for (const visible of [[], [source.slice(0, 200)], [encode(cache, await run(cache, branches, branchReport()))]]) {
    const wire = JSON.parse(encode(cache, second, visible));
    assert.ok(wire.stable_body); assert.equal(wire.latest_index.last_updated_ms, 200);
    assert.deepEqual(rebuild(wire), second.result);
  }
  assert.deepEqual(cache.readEntries(), []);
  const nextLoop = create({ readEntries: cache.readEntries() });
  const next = await run(nextLoop, references, page(300));
  assert.equal(next.cache?.hit, false); assert.ok(JSON.parse(encode(nextLoop, next, [source])).stable_body);
});

test('引用上下文恢复保留当前index，裁掉来源后不会悬空引用', async () => {
  const cache = create(); const first = await run(cache); const source = encode(cache, first);
  const second = await run(cache, references, page(200)); const reference = encode(cache, second, [source]);
  const origin = { content: source }; const repeated = { content: reference };
  cache.rememberExchange(origin, first); cache.rememberExchange(repeated, second);
  const history = [{ role: 'assistant', content: '', toolExchange: [origin, repeated] }];
  cache.restoreContext(history); const complete = repeated.content;
  assert.equal(JSON.parse(complete).latest_index.last_updated_ms, 200);
  cache.compressContext(history); assert.equal(repeated.content, reference);
  cache.restoreContext(history); history[0].toolExchange = [repeated]; cache.compressContext(history);
  assert.equal(repeated.content, complete); assert.ok(JSON.parse(repeated.content).stable_body);
});

test('新引用和分支入口沿用开关、工作区与TTL边界而不跨配置复用', async () => {
  for (const [call, result] of [[references, page()], [branches, branchReport()]]) {
    const disabled = create({ freshEnabled: false });
    assert.equal((await run(disabled, call, result)).cache, undefined);
    const unbound = new ToolResultCache('', undefined, undefined, { freshEnabled: true });
    assert.equal((await run(unbound, call, result)).cache, undefined);
    let now = 10; const cache = create({}, () => now);
    const first = await run(cache, call, result); now += TOOL_CACHE_TTL_MS;
    const expired = await run(cache, call, result);
    assert.equal(expired.cache?.hit, false); assert.notEqual(expired.cache.reference, first.cache.reference);
  }
});

test('失败、异常、已标记停止和取消不得以新入口的旧成功结果回填', async () => {
  for (const [call, result] of [[references, page()], [branches, branchReport()]]) {
    const cache = create(); await run(cache, call, result);
    const failure = await run(cache, call, { success: false, error: 'explicit revoked fixture' });
    assert.equal(failure.cache, undefined); assert.equal(cache.getStats().entries, 0);
    await run(cache, call, result);
    await assert.rejects(cache.execute(call, undefined, async () => { throw new Error('host unavailable'); }), /host unavailable/);
    assert.equal(cache.getStats().entries, 0);
    const controller = new AbortController();
    const stop = { success: false, error: 'stop', stopFailure: { kind: 'git_stop_unconfirmed', operation: 'explicit fixture' } };
    assert.deepEqual(await cache.execute(call, controller.signal, async () => { controller.abort(); return stop; }), stop);
    await assert.rejects(cache.execute(call, controller.signal, async () => result), { name: 'AbortError' });
  }
});

test('宿主查询期间发生清理或取消，不将迟到成功安装为引用来源', async () => {
  for (const [call, result] of [[references, page()], [branches, branchReport()]]) {
    const cache = create(); const controller = new AbortController();
    const cleared = await cache.execute(call, undefined, async () => { cache.clear(); return structuredClone(result); });
    assert.equal(cleared.cache, undefined); assert.equal(cache.getStats().entries, 0);
    await assert.rejects(cache.execute(call, controller.signal, async () => {
      controller.abort(); return structuredClone(result);
    }), { name: 'AbortError' });
    assert.equal(cache.getStats().entries, 0);
  }
});

