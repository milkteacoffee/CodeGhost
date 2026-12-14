import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as log from '../api/executionLog';
import { createPersistentKvFixture } from './persistent-kv-fixture';

test('实际预算诊断落入白名单，非法数字和原始请求内容不入日志', async () => {
  const events: log.LogEvent[] = [];
  const invoke = createPersistentKvFixture(async (command, args) => {
    if (command === 'append_execution_logs') {
      events.push(...args!.events as log.LogEvent[]);
      return null;
    }
    if (command === 'execution_log_status') return { active: true, configured: true };
    throw new Error('unexpected synthetic command');
  });
  Object.assign(globalThis, { window: Object.assign(new EventTarget(), { __TAURI_INTERNALS__: { invoke } }) });
  const dispose = log.initializeExecutionLogging();
  try {
    const request = log.beginExecutionLog('model', 'request', { providerId: 'private-provider', model: 'private-model',
      protocol: 'responses', maxOutputTokens: 32768, thinkingBudgetTokens: 8192, reasoningEffort: 'xhigh',
      reasoningEnabled: true, replayItems: 2, encrypted_content: 'synthetic-secret',
    } as never);
    request.finish('success');
    request.finish('failure');
    for (const invalid of [-1, 0, 1.5, NaN, Infinity, 1000001]) {
      log.recordExecutionLog({ category: 'model', phase: 'info', operation: 'request', maxOutputTokens: invalid,
        thinkingBudgetTokens: invalid, reasoningEffort: 'synthetic-secret', replayItems: 100001,
        prompt: 'synthetic-secret' } as never);
    }
    await log.flushExecutionLogs();
    const requests = events.filter(event => event.category === 'model' && event.phase !== 'info');
    assert.deepEqual(requests.map(event => event.phase), ['start', 'success']);
    for (const event of requests) {
      assert.equal(event.maxOutputTokens, 32768);
      assert.equal(event.thinkingBudgetTokens, 8192);
      assert.equal(event.reasoningEffort, 'xhigh');
      assert.equal(event.reasoningEnabled, true);
      assert.equal(event.replayItems, 2);
    }
    for (const event of events.filter(event => event.category === 'model' && event.phase === 'info')) {
      assert.equal(event.maxOutputTokens, undefined);
      assert.equal(event.thinkingBudgetTokens, undefined);
      assert.equal(event.reasoningEffort, undefined);
      assert.equal(event.replayItems, undefined);
    }
    assert.doesNotMatch(JSON.stringify(events), /synthetic-secret|encrypted_content|private-provider|private-model/);
  } finally {
    dispose();
  }
});
