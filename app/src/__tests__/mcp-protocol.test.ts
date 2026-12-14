import assert from 'node:assert/strict';

function ok(condition: unknown, message: string): asserts condition {
  assert.ok(condition, message);
}

// mcp.ts 会引入 @tauri-apps 的 fetch 与 invoke；这些测试只覆盖纯解析逻辑与入参校验，
// 不发起任何网络请求，因此只需要保证模块能被加载。
const { getMcpPrompt, parseMcpCapabilities, readMcpResource } = await import('../api/mcp');

// ── 能力解析：缺失一律按不支持处理 ─────────────────────
const empty = parseMcpCapabilities(undefined);
ok(empty.tools === false && empty.resources === false && empty.prompts === false, '未声明能力时三项都不可用');

const nulled = parseMcpCapabilities(null);
ok(nulled.tools === false, 'null 能力按不可用处理');

ok(parseMcpCapabilities('bad').tools === false, '非对象能力按不可用处理');
ok(parseMcpCapabilities(42).prompts === false, '数字能力按不可用处理');

const full = parseMcpCapabilities({ tools: {}, resources: { subscribe: true }, prompts: {} });
ok(full.tools && full.resources && full.prompts, '声明的能力被识别');

const explicitFalse = parseMcpCapabilities({ tools: {}, resources: false, prompts: {} });
ok(explicitFalse.resources === false, '显式 false 的能力仍按不可用处理');
ok(explicitFalse.tools === true, '同一对象内其他能力不受影响');

const withNull = parseMcpCapabilities({ tools: {}, resources: null });
ok(withNull.resources === false, 'null 值能力按不可用处理');

// 返回对象必须是副本：调用方改动它不应污染后续解析。
const first = parseMcpCapabilities({ tools: {} });
(first as { tools: boolean }).tools = false;
ok(parseMcpCapabilities({ tools: {} }).tools === true, '解析结果不是共享对象');

// ── 入参校验：错误要在发出请求前暴露 ──────────────────
await assert.rejects(
  () => readMcpResource('', 'file:///a.txt'),
  /缺少 MCP Server ID/,
  '缺少 Server ID 时直接报错',
);
await assert.rejects(
  () => readMcpResource('server-1', '   '),
  /URI 不能为空/,
  '空 URI 时直接报错，不发出无意义请求',
);
await assert.rejects(
  () => getMcpPrompt('', 'review'),
  /缺少 MCP Server ID/,
  '缺少 Server ID 时取提示词报错',
);
await assert.rejects(
  () => getMcpPrompt('server-1', ''),
  /提示词名不能为空/,
  '空提示词名时直接报错',
);

console.log('mcp-protocol.test: 全部通过');
