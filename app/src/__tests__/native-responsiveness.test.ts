import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCoalescedTask } from '../api/coalescedTask';
import { createReadStageRecovery, markStreamInterruption } from '../api/readStageRecovery';
import { consumeSse } from '../api/chat';
import { invokeNativeOperation } from '../api/nativeOperation';


test('原生操作沿用取消标识且等待真实回执，预先停止不发起操作', async () => {
  const previous = globalThis.window;
  const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
  let rejectOperation: (error: Error) => void = () => undefined;
  const controller = new AbortController();
  globalThis.window = { __TAURI_INTERNALS__: { invoke(command: string, args: Record<string, unknown>) {
    calls.push({ command, args });
    if (command === 'cancel_command') { rejectOperation(Error('Request cancelled')); return Promise.resolve(); }
    return new Promise((_resolve, reject) => { rejectOperation = reject; });
  } } } as unknown as Window & typeof globalThis;
  try {
    const pending = invokeNativeOperation('write_file', { path: 'not-a-real-file' }, controller.signal);
    controller.abort();
    await assert.rejects(pending, /cancelled/);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].args.__codeghostOperationId, calls[1].args.commandId);
    await assert.rejects(invokeNativeOperation('write_file', {}, controller.signal), error => (error as Error).name === 'AbortError');
    assert.equal(calls.length, 2);
  } finally { globalThis.window = previous; }
});

function readStage() {

  const recovery = createReadStageRecovery();
  recovery.attempted('read_files');
  recovery.completed('read_files', true);
  return recovery;
}

const interruption = () => markStreamInterruption(new Error('STREAM_INCOMPLETE'));

test('快速刷新合并为一个在途任务和一个最新补刷', async () => {
  const task = createCoalescedTask();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  const first = task.run(async () => { count++; await blocked; });
  await Promise.resolve();
  const waiting = Array.from({ length: 1000 }, () => task.run(async () => { count++; }));
  assert(waiting.every(promise => promise === first));
  assert.equal(count, 1);
  release();
  await Promise.all(waiting);
  assert.equal(count, 2);
});

test('卸载丢弃排队刷新，失败后可以再次刷新', async () => {
  const task = createCoalescedTask();
  let count = 0;
  const obsolete = task.run(async () => { count++; });
  task.invalidate();
  await obsolete;
  assert.equal(count, 0);
  await assert.rejects(task.run(async () => { throw Error('fixture'); }), /fixture/);
  await task.run(async () => { count++; });
  assert.equal(count, 1);
});

test('只对有完整读取证据的真实断流续跑一次', () => {
  const stage = readStage();
  assert(stage.recover(interruption()));
  assert.equal(stage.recover(interruption()), false);
  assert.equal(createReadStageRecovery().recover(interruption()), false);
});

test('取消、伪造字符串与无效协议不能触发续跑', () => {
  const controller = new AbortController(); controller.abort();
  assert.equal(readStage().recover(interruption(), controller.signal), false);
  for (const error of [new Error('STREAM_INCOMPLETE'), new Error('STREAM_INVALID_TOOL_CALL'), new Error('STREAM_OUTPUT_INCOMPLETE'), 'STREAM_INCOMPLETE']) {
    assert.equal(readStage().recover(error), false);
  }
});

test('写入、命令、模型生成、MCP及派发后的断流不自动重放', () => {
  for (const name of ['write_file', 'replace_text', 'exec_command', 'generate_image', 'mcp_call_tool', 'dispatch_subagents']) {
    const stage = readStage(); stage.attempted(name);
    assert.equal(stage.recover(interruption()), false, name);
  }
});

test('完整finish_reason不带DONE仍兼容，截断工具参数绝不放行', async () => {
  const finished = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n';
  await consumeSse(new Response(finished), () => undefined);
  const truncated = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"write_file","arguments":"{"}}]}}]}\n\n';
  let failure: unknown;
  try { await consumeSse(new Response(truncated), () => undefined); } catch (error) { failure = error; }
  assert.match(String(failure), /STREAM_INCOMPLETE/);
  assert(readStage().recover(failure));
});

test('大量已缓存SSE事件仍让出事件循环并及时响应停止', async () => {
  const event = 'data: {"choices":[{"delta":{"content":"fixture"}}]}\n\n';
  const controller = new AbortController();
  let delivered = 0;
  const timer = setTimeout(() => controller.abort(), 0);
  try {
    await assert.rejects(consumeSse(new Response(event.repeat(100000) + 'data: [DONE]\n\n'), () => { delivered++; }, controller.signal), error => (error as Error).name === 'AbortError');
    assert(delivered < 100000, '不能在处理完整个突发响应后才响应停止');
  } finally { clearTimeout(timer); }
});
