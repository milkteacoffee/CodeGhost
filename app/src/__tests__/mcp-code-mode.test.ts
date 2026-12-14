import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeModeTrustIdentity, trustedCodeModeTool, executeMcpCodeMode, discoverCodeModeTools, type CodeModeContext } from '../api/mcpCodeMode';
import { newMcpServer } from '../api/agentSettings';
import type { ToolCall } from '../api/tools';
import { markStopUnconfirmed } from '../api/executionFailure';

test('批量外层保留内部未知结果和停止事实，不能继续下一工具', async () => {
  const failure = { kind: 'git_stop_unconfirmed' as const, operation: 'mcp', cleanup_timeout_ms: 1, process_exited: false,
    stdout_eof: false, stderr_eof: false, close_received: false, stream_error: true, kill_error: 'fixture' };
  for (const mode of ['unknown', 'returned-stop', 'thrown-stop']) {
    const { context, calls } = fixture();
    context.invoke = async call => {
      calls.push(call);
      if (mode === 'thrown-stop') throw markStopUnconfirmed(new Error('inner stop'), failure);
      return { success: false, ...(mode === 'unknown' ? { outcomeUnknown: true as const } : { stopFailure: failure }) };
    };
    const result = await executeMcpCodeMode('const x = await tools.call("docs/lookup", {}); const y = await tools.call("docs/lookup", {}); return y;', context);
    assert.equal(result.success, false); assert.equal(calls.length, 1);
    if (mode === 'unknown') assert.equal(result.outcomeUnknown, true);
    else assert.deepEqual(result.stopFailure, failure);
  }
});

function fixture() {
  const calls: ToolCall[] = [];
  const trusted = new Set(['docs/lookup']);
  const context: CodeModeContext = { discovered: new Set(['docs/lookup']), trusted: id => trusted.has(id), remaining: 32,
    invoke: async call => { calls.push(call); return { success: true, result: { content: [{ text: call.arguments.arguments.query }] } }; } };
  return { context, calls, trusted };
}

test('单次脚本内顺序组合只读工具并只返回最终投影', async () => {
  const { context, calls } = fixture();
  const result = await executeMcpCodeMode('const x = await tools.call("docs/lookup", {query: "first"}); const y = await tools.call("docs/lookup", {query: x.content[0].text}); return {answer: y.content[0].text};', context);
  assert.equal(result.success, true);
  assert.deepEqual(result.result, { value: { answer: 'first' }, completedCalls: 2, remainingCalls: 30 });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].arguments.arguments, { query: 'first' });
});

test('先解析整段再执行：循环、宿主、构造器、导入、未知变量和语法错误零调用', async () => {
  for (const attack of [
    'while (true) {}', 'return globalThis;', 'return process;', 'return fetch("https://example.invalid");',
    'import fs from "fs";', 'const x = {}; return x.constructor;', 'const x = {}; return x["__proto__"];',
    'const x = {prototype: 1}; return x;', 'const x = await tools.call("docs/lookup", {}); while(true){}',
    'const return = 1; return return;', 'const x = {value: 1}; return x[value];', 'const x = {}; return x."value";',
    'const x = await tools.call("docs/lookup", {}); return missing;',
    'const x = await tools.call("docs/lookup", {}); return x; return x;',
    'const id = "docs/lookup"; const x = await tools.call(id, {}); return x;',
    'return ' + '['.repeat(30) + '0' + ']'.repeat(30) + ';',
  ]) {
    const { context, calls } = fixture();
    const result = await executeMcpCodeMode(attack, context);
    assert.equal(result.success, false, attack);
    assert.equal(calls.length, 0, attack);
  }
});

test('可信只读名单绑定连接配置，换地址、命令或环境自动失效', () => {
  const server = { ...newMcpServer(), id: 'docs', enabled: true, endpoint: 'fixture', codeModeReadOnlyTools: ['lookup'] };
  server.codeModeTrustDigest = codeModeTrustIdentity(server);
  assert.equal(trustedCodeModeTool(server, 'docs/lookup'), true);
  assert.equal(trustedCodeModeTool({ ...server, endpoint: 'other' }, 'docs/lookup'), false);
  assert.equal(trustedCodeModeTool({ ...server, env: 'DIFFERENT=1' }, 'docs/lookup'), false);
  assert.equal(trustedCodeModeTool({ ...server, enabled: false }, 'docs/lookup'), false);
});

test('未知工具、未发现、名单撤销和预算超限不会发起调用', async () => {
  for (const patch of [ { discovered: new Set<string>() }, { trusted: () => false }, { remaining: 0 } ]) {
    const { context, calls } = fixture();
    const result = await executeMcpCodeMode('const x = await tools.call("docs/lookup", {}); return x;', { ...context, ...patch });
    assert.equal(result.success, false); assert.equal(calls.length, 0);
  }
  const { context, calls, trusted } = fixture();
  context.invoke = async call => { calls.push(call); trusted.clear(); return { success: true, result: {} }; };
  const result = await executeMcpCodeMode('const x = await tools.call("docs/lookup", {}); const y = await tools.call("docs/lookup", {}); return y;', context);
  assert.equal(result.success, false); assert.equal(calls.length, 1); assert.equal(context.remaining, 31);
});

test('取消、工具错误与过量输出停止后续调用并保留实际调用数', async () => {
  for (const kind of ['cancel', 'isError', 'output', 'nonfinite']) {
    const { context, calls } = fixture();
    const controller = new AbortController(); context.signal = controller.signal;
    context.invoke = async call => {
      calls.push(call); if (kind === 'cancel') controller.abort();
      return { success: true, result: kind === 'isError' ? { isError: true } : kind === 'output' ? 'x'.repeat(64001) : kind === 'nonfinite' ? { value: Infinity } : {} };
    };
    const result = await executeMcpCodeMode('const x = await tools.call("docs/lookup", {}); const y = await tools.call("docs/lookup", {}); return y;', context);
    assert.equal(result.success, false, kind); assert.equal(calls.length, 1, kind); assert.equal(result.result.completedCalls, 1);
  }
});

test('渐进目录只登记本轮实际返回的工具；聚合目录和失败不授予发现资格', () => {
  const known = new Set<string>();
  discoverCodeModeTools({ name: 'mcp_list_tools', arguments: {} }, { success: true, result: { progressive: true, servers: [{ server_id: 'docs' }] } }, known);
  assert.equal(known.size, 0);
  discoverCodeModeTools({ name: 'mcp_search_tools', arguments: {} }, { success: true, result: [{ server_id: 'docs', name: 'lookup' }] }, known);
  assert.deepEqual([...known], ['docs/lookup']);
  discoverCodeModeTools({ name: 'mcp_list_tools', arguments: {} }, { success: false, result: { tools: [{ server_id: 'evil', name: 'write' }] } }, known);
  assert.equal(known.size, 1);
});
