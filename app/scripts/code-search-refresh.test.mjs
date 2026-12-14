import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { installGlobals } from './headless-run.mjs';

const workspace = resolve('.dgb-local/code-search-refresh-fixture');
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
const { ToolResultCache } = await import('../src/api/toolResultCache.ts');
const { executeTool } = await import('../src/api/tools.ts');
const { AGENT_TOOL_DEFINITIONS } = await import('../src/api/toolSchemas.ts');
const create = () => new ToolResultCache(workspace, undefined, undefined, { enabled: false, freshEnabled: true });
const call = refresh => ({ name: 'search_code', arguments: { query: 'heliotrope', limit: 10,
  path_prefix: 'src', ...(refresh === undefined ? {} : { refresh }) } });
const page = (stamp = 1, note = '完整扫描；不是多文件原子快照') => ({ success: true, result: {
  items: [{ relative_path: 'src/auth.ts', score: 1, line: 1, end_line: 1, snippet: 'const heliotrope = 1;',
    omitted_lines: 0, omitted_chars: 0 }], total: 1, omitted: 0, note,
  index: { workspace_path: workspace, files: 1, last_updated_ms: stamp, snapshot_revision: 1,
    warnings: [], scan: { unreadable: 0, walk_errors: 0 } },
} });

test('内容刷新为可选布尔参数，工具说明区分监听和完整扫描', () => {
  const tool = AGENT_TOOL_DEFINITIONS.find(tool => tool.name === 'search_code');
  assert.equal(tool.inputSchema.properties.refresh.type, 'boolean');
  assert.ok(!tool.inputSchema.required.includes('refresh'));
  assert.match(tool.description, /refresh:true/);
  assert.match(tool.description, /不是语义检索/);
  assert.match(tool.description, /额外本地IO/);
});

test('缺省、显式false和true分别建键，重复仍逐次执行宿主', async () => {
  const cache = create();
  let executed = 0;
  for (const refresh of [undefined, false, true]) {
    const original = call(refresh);
    const saved = structuredClone(original);
    const run = async () => { executed++; return page(executed); };
    const first = await cache.execute(original, undefined, run);
    assert.equal(first.cache.hit, false);
    const reordered = { name: original.name, arguments: Object.fromEntries(Object.entries(original.arguments).reverse()) };
    const second = await cache.execute(reordered, undefined, run);
    assert.equal(second.cache.hit, true);
    assert.equal(second.cache.mode, 'index_body');
    assert.deepEqual(original, saved);
  }
  assert.equal(executed, 6);
  assert.equal(cache.getStats().freshMatches, 3);
  assert.equal(cache.getStats().entries, 3);
});

test('非法refresh不参与正文复用，也不强制转换为true', async () => {
  for (const refresh of [null, 'true', 'false', 1, 0, {}, []]) {
    const cache = create();
    let executed = 0;
    const result = await cache.execute(call(refresh), undefined, async () => { executed++; return page(); });
    assert.equal(executed, 1);
    assert.equal(result.cache, undefined);
    assert.equal(cache.getStats().freshChecks, 0);
  }
});

test('刷新方式说明属于稳定正文，变化必须完整回灌而非引用旧说明', async () => {
  const cache = create();
  const first = await cache.execute(call(true), undefined, async () => page(1));
  const current = await cache.execute(call(true), undefined, async () => page(2, '扫描不完整，仍有未读文件'));
  assert.equal(current.cache.hit, false);
  assert.notEqual(current.cache.reference, first.cache.reference);
  const wire = JSON.parse(cache.modelContent(current, 'fallback', []));
  assert.match(wire.stable_body.note, /扫描不完整/);
  assert.equal(wire.latest_index.last_updated_ms, 2);
});

test('相同刷新正文只复用正文，最新索引状态和警告不沿用旧值', async () => {
  const cache = create();
  const first = await cache.execute(call(true), undefined, async () => page(1));
  const source = cache.modelContent(first, 'fallback', []);
  const newer = page(2);
  newer.result.index.warnings.push('本次扫描说明');
  const result = await cache.execute(call(true), undefined, async () => newer);
  const wire = JSON.parse(cache.modelContent(result, 'fallback', [source]));
  assert.ok(wire.body_reference);
  assert.deepEqual(wire.latest_index.warnings, ['本次扫描说明']);
  assert.equal(wire.latest_index.last_updated_ms, 2);
});

test('刷新失败清除旧正文，下一次成功不得声称命中', async () => {
  const cache = create();
  await cache.execute(call(true), undefined, async () => page());
  const failure = { success: false, error: '索引提交点已变更，请重新查询' };
  assert.equal(await cache.execute(call(true), undefined, async () => failure), failure);
  assert.equal(cache.getStats().entries, 0);
  const recovered = await cache.execute(call(true), undefined, async () => page());
  assert.equal(recovered.cache.hit, false);
});

test('真实executeTool原样传递布尔与缺省，不修改权限或工作区', async () => {
  const original = window.__TAURI_INTERNALS__.invoke;
  const observed = [];
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command !== 'code_intelligence') return original(command, args);
    observed.push(structuredClone(args));
    return page().result;
  };
  try {
    for (const refresh of [undefined, false, true]) {
      const result = await executeTool(call(refresh), { workspacePath: workspace });
      assert.equal(result.success, true);
      const args = observed.at(-1);
      assert.equal(args.request.operation, 'search_code');
      assert.equal(args.request.refresh, refresh);
      assert.equal(args.workspacePath, workspace);
    }
    assert.equal(observed.length, 3);
    const omitted = { name: 'search_code', arguments: { query: 'heliotrope', refresh: true } };
    assert.equal((await executeTool(omitted, { workspacePath: workspace })).success, true);
    assert.equal(observed.at(-1).request.path_prefix, '');
    assert.equal(observed.at(-1).request.refresh, true);
  } finally {
    window.__TAURI_INTERNALS__.invoke = original;
  }
});
