import assert from 'node:assert/strict';
import type { LanguageServerConfig } from '../api/agentSettings';

const calls: string[] = [];
let mode = 'semantic';
const position = { relative_path: 'src/main.ts', line: 3, column: 9, preview: 'config', server_name: 'fixture', semantic: true };
(globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: async (command: string, args: any) => {
  calls.push(command);
  if (command === 'lsp_references') {
    if (mode === 'failure') throw new Error('fixture timeout');
    return mode === 'empty' ? [] : [position, { ...position, line: 4 }];
  }
  if (command === 'lsp_definition') {
    if (mode === 'definition-failure') throw new Error('definition unavailable');
    return [position];
  }
  if (command === 'code_intelligence') {
    assert.equal(args.workspacePath, 'D:/fixture');
    assert.equal(args.request.operation, 'find_references');
    return { items: [{ ...position, confidence: 'syntactic' }], total: 1, omitted: 0 };
  }
  throw new Error(`unexpected command ${command}`);
} } };
const { findCodeReferences } = await import('../api/codeIntelligence');
const server: LanguageServerConfig = { id: 'fixture', name: 'fixture', command: 'fixture-lsp', args: '', enabled: true, extensions: 'ts' };
const query = { symbol: 'config', path: 'src/main.ts', line: 3, column: 9 };
const semantic = await findCodeReferences({ ...query, max_results: 1 }, [server], 'D:/fixture');
assert.equal(semantic.confidence, 'semantic');
assert.equal(semantic.items[0].is_definition, true);
assert.equal(semantic.omitted, 1);
assert.equal(semantic.total, null);
assert.equal(semantic.more_possible, true);
assert.deepEqual(calls.splice(0), ['lsp_references', 'lsp_definition']);
mode = 'empty';
assert.deepEqual((await findCodeReferences(query, [server], 'D:/fixture')).items, []);
assert.ok(!calls.includes('code_intelligence'), '空语义结果不得伪装为故障降级');
calls.length = 0;
mode = 'definition-failure';
const unknown = await findCodeReferences(query, [server], 'D:/fixture');
assert.equal(unknown.items[0].is_definition, null);
assert.match(unknown.note, /定义查询失败/);
mode = 'failure';
const fallback = await findCodeReferences(query, [server], 'D:/fixture');
assert.equal(fallback.items[0].confidence, 'syntactic');
assert.match(fallback.fallback_reason, /fixture timeout/);
calls.length = 0;
const unpositioned = await findCodeReferences({ symbol: 'config', path: 'src/main.ts' }, [server], 'D:/fixture');
assert.match(unpositioned.fallback_reason, /精确/);
assert.deepEqual(calls, ['code_intelligence']);
const { AGENT_TOOL_DEFINITIONS } = await import('../api/toolSchemas');
const { isReadOnlyTool } = await import('../api/tools');
const { HEADLESS_READ_ONLY_TOOLS } = await import('../api/headless');
const { SUB_AGENT_READ_TOOLS } = await import('../api/subAgentTools');
for (const name of ['search_code', 'project_overview', 'call_hierarchy'] as const) {
  assert.ok(AGENT_TOOL_DEFINITIONS.some(tool => tool.name === name));
  assert.ok(isReadOnlyTool(name));
  assert.ok(HEADLESS_READ_ONLY_TOOLS.includes(name));
  assert.ok(SUB_AGENT_READ_TOOLS.includes(name));
}
assert.match(AGENT_TOOL_DEFINITIONS.find(tool => tool.name === 'search_code')!.description, /不是语义检索/);
console.log('PASS 代码理解工具注册、LSP优先、空结果不降级、显式失败降级与截断披露');
const { spawnSync } = await import('node:child_process');
const refresh = spawnSync(process.execPath, ['--import', 'tsx', '--test', 'scripts/code-search-refresh.test.mjs'],
  { encoding: 'utf8', timeout: 30_000 });
assert.equal(refresh.status, 0, refresh.stdout + refresh.stderr);
console.log(refresh.stdout);
