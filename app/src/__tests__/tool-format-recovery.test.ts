import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createToolFormatRecovery, MAX_TOOL_FORMAT_REPAIRS, ToolCallFormatError, type ToolFormatRecoveryEvent } from '../api/toolFormatRecovery';
import { installPersistentKvFixture } from './persistent-kv-fixture';

test('仅原生格式异常可修复，三次上限、取消和无权错误都明确停止', () => {
  const recovery = createToolFormatRecovery();
  assert.equal(recovery.recover(new Error('STREAM_INVALID_TOOL_CALL: callback')), undefined);
  assert.equal(recovery.recover(new Error('API_401')), undefined);
  const error = new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', 'JSON 不完整');
  for (let attempt = 1; attempt <= MAX_TOOL_FORMAT_REPAIRS; attempt++) {
    const result = recovery.recover(error)!;
    assert.equal(result.event.attempt, attempt); assert.equal(result.event.maxAttempts, 3);
    assert.match(result.prompt, /没有执行任何工具/); assert.match(result.prompt, /不要重做/);
  }
  assert.throws(() => recovery.recover(error), /TOOL_FORMAT_RECOVERY_EXHAUSTED/);
  const abort = new AbortController(); abort.abort(new Error('cancelled-fixture'));
  assert.throws(() => createToolFormatRecovery().recover(error, abort.signal), /cancelled-fixture/);
});

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
let executions = 0;
const invoke = async (command: string) => {
  if (command === 'get_api_key') return 'synthetic-tool-repair';
  if (command === 'exec_command') { executions++; return { success: true, exit_code: 0, stdout: 'fixture', stderr: '', workspace_changes: { paths: [], total: 0, complete: true } }; }
  if (command === 'path_exists') return { success: true, data: false };
  throw new Error('Unexpected fixture command: ' + command);
};
Object.assign(globalThis, { window: { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true } });
installPersistentKvFixture();
const bodies: any[] = [];
let replies: unknown[] = [];
let networkError: Error | undefined;
globalThis.fetch = async (_url, options) => {
  bodies.push(JSON.parse(String(options?.body)));
  if (networkError) throw networkError;
  const reply = replies.shift();
  assert.ok(reply, '不能发生未预期的额外请求');
  const delta = typeof reply === 'string' ? { content: reply } : reply;
  return new Response('data: ' + JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const { runAgent } = await import('../api/agent');
const { presentFailure } = await import('../api/failurePresentation');
const { TaskUsageBudget, TaskBudgetPaused } = await import('../api/taskUsageBudget');
const options = { providerId: 'deepseek', model: 'repair-fixture', mode: 'fullauto' as const, maxIterations: 2 };
const badNative = { tool_calls: [{ index: 0, id: 'broken', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":' } }] };
const reset = () => { bodies.length = 0; executions = 0; networkError = undefined; };

await test('真实 Agent 与 SSE：非原生文本和无效 JSON 被模型修正，不执行坏响应', async () => {
  for (const bad of ['<tool_call>{}</tool_call>', badNative]) {
    reset(); replies = [bad, '这是修正后的说明。'];
    const progress: ToolFormatRecoveryEvent[] = [];
    const result = await runAgent('简短说明，不修改文件', { ...options, onToolFormatRecovery: event => progress.push(event) });
    assert.equal(bodies.length, 2); assert.equal(executions, 0); assert.match(result.text, /修正后的说明/);
    assert.deepEqual(progress.map(event => event.phase), ['correcting', 'finished']);
    assert.match(JSON.stringify(bodies[1]), /工具格式修正 1\/3/);
    assert.ok(result.requestCosts, '修正请求仍有费用回执');
  }
});
await test('真实 Agent：三次修复后失败，无第四次修复请求', async () => {
  reset(); replies = [badNative, badNative, badNative, badNative];
  await assert.rejects(() => runAgent('简短说明，不修改文件', options), /TOOL_FORMAT_RECOVERY_EXHAUSTED/);
  assert.equal(bodies.length, 4); assert.equal(executions, 0);
  assert.equal(presentFailure('TOOL_FORMAT_RECOVERY_EXHAUSTED: failed').label, '重试');
});
await test('同一响应中有一个无效调用时，整批不执行，修正后也不执行旧调用', async () => {
  reset();
  replies = [{ tool_calls: [{ index: 0, id: 'valid-but-not-executed', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"node","args":["--version"]}' } },
    { ...badNative.tool_calls[0], index: 1 }] }, '格式已修正，不需要执行命令。'];
  await runAgent('只解释调用格式', { ...options, workspacePath: 'D:/fixture/tool-repair' });
  assert.equal(bodies.length, 2); assert.equal(executions, 0);
});
await test('真实 Agent：已执行操作不重放，修复只继续下一步', async () => {
  reset(); replies = [{ tool_calls: [{ index: 0, id: 'executed', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"node","args":["--version"]}' } }] }, badNative, '命令已执行，保持现有结果。'];
  await runAgent('运行 node --version，然后说明结果', { ...options, workspacePath: 'D:/fixture/tool-repair', maxIterations: 4 });
  assert.equal(bodies.length, 3); assert.equal(executions, 1);
  assert.match(JSON.stringify(bodies[2]), /tool/);
});
await test('取消与预算停止优先，不为修复扩大费用上限', async () => {
  reset(); replies = [badNative, '不得请求'];
  const controller = new AbortController();
  await assert.rejects(() => runAgent('只说明', { ...options, signal: controller.signal, onToolFormatRecovery: () => controller.abort(new Error('fixture-cancel')) }), /fixture-cancel/);
  assert.equal(bodies.length, 1);
  reset(); replies = [badNative, '不得请求'];
  const budget = new TaskUsageBudget(undefined);
  let admissions = 0;
  budget.beginRequest = async signal => { signal?.throwIfAborted(); if (++admissions > 1) throw new TaskBudgetPaused(); return () => {}; };
  await assert.rejects(() => runAgent('只说明', { ...options, taskUsageBudget: budget }), /单任务成本已达上限/);
  assert.equal(bodies.length, 1);
});
