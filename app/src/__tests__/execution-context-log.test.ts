import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { LogEvent } from '../api/executionLog';

const entries: LogEvent[] = [];
const fixture = createPersistentKvFixture(async (command, args = {}) => {
  if (command === 'append_execution_logs') entries.push(...JSON.parse(JSON.stringify(args.events)));
  return null;
});
const windowFixture = new EventTarget();
Object.assign(windowFixture, { __TAURI_INTERNALS__: { invoke: fixture } });
Object.assign(globalThis, { window: windowFixture });
const { beginExecutionLog, flushExecutionLogs, initializeExecutionLogging, recordExecutionLog } = await import('../api/executionLog');

test('上下文日志保留输入估算、窗口、恢复目标和真实回传标量，不记录正文或密钥', async () => {
  const stop = initializeExecutionLogging();
  try {
    const log = beginExecutionLog('model', 'request', { estimatedInputTokens: 810312, calibratedInputTokens: 810312,
      contextWindowTokens: 1000000, recoveryInputTokens: 648249, maxOutputTokens: 65536,
      providerId: 'private-provider', model: 'private-model', sessionId: 'private-session' });
    log.finish('success', { inputTokens: 750000 });
    await flushExecutionLogs();
    const rows = entries.filter(event => event.traceId === log.traceId);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.estimatedInputTokens, 810312);
      assert.equal(row.calibratedInputTokens, 810312);
      assert.equal(row.contextWindowTokens, 1000000);
      assert.equal(row.recoveryInputTokens, 648249);
      assert.equal(row.maxOutputTokens, 65536);
    }
    assert.equal(rows[0].inputTokens, undefined);
    assert.equal(rows[1].inputTokens, 750000);
    assert.doesNotMatch(JSON.stringify(rows), /private-|requestBody|apiKey/);
    for (const count of [-1, 1.2, NaN, Infinity, 1000000001]) recordExecutionLog({ category: 'model', phase: 'info', operation: 'request',
      estimatedInputTokens: count, calibratedInputTokens: count, contextWindowTokens: count, recoveryInputTokens: count, inputTokens: count });
    await flushExecutionLogs();
    for (const row of entries.slice(-5)) {
      assert.equal(row.estimatedInputTokens, undefined);
      assert.equal(row.calibratedInputTokens, undefined);
      assert.equal(row.contextWindowTokens, undefined);
      assert.equal(row.recoveryInputTokens, undefined);
      assert.equal(row.inputTokens, undefined);
    }
  } finally { stop(); }
});
