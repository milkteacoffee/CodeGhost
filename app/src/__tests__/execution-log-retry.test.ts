import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as log from '../api/executionLog';

test('持续日志故障退避至30秒、通知去重、手动立即恢复、销毁取消后台任务', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let notifications = 0;
  let appendCalls = 0;
  let failAppend = false;
  let maxBatch = 0;
  Object.assign(globalThis, { window: Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {
    invoke: async (command: string, args: { events?: unknown[] } = {}) => {
      if (command === 'append_execution_logs') {
        appendCalls += 1; maxBatch = Math.max(maxBatch, args.events!.length);
        if (failAppend) throw new Error('synthetic disk failure');
        return null;
      }
      if (command === 'execution_log_status') return { active: true, configured: true };
      throw new Error('Unexpected synthetic command');
    },
  } }) });
  const dispose = log.initializeExecutionLogging();
  await log.flushExecutionLogs();
  const unsubscribe = log.subscribeExecutionLog(() => { notifications += 1; });
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    failAppend = true; log.recordExecutionLog({ category: 'app', phase: 'failure', operation: 'ready' });
    await assert.rejects(log.flushExecutionLogs(), /日志写入失败/);
    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      const before = appendCalls;
      log.recordExecutionLog({ category: 'app', phase: 'failure', operation: 'ready' });
      context.mock.timers.tick(delay - 1); await settle(); assert.equal(appendCalls, before);
      context.mock.timers.tick(1); await settle(); assert.equal(appendCalls, before + 1);
    }
    for (let index = 0; index < 520; index += 1) log.recordExecutionLog({ category: 'app', phase: 'failure', operation: 'ready' });
    assert.equal(notifications, 1);
    await assert.rejects(log.flushExecutionLogs(), /日志写入失败/); assert.equal(notifications, 1);
    failAppend = false; await log.flushExecutionLogs();
    assert.equal(notifications, 2); assert.equal((await log.getExecutionLogStatus()).active, true);
    assert.equal(maxBatch, 100); assert.ok((await log.getExecutionLogStatus()).droppedEvents! > 20);
    const before = appendCalls;
    log.recordExecutionLog({ category: 'app', phase: 'failure', operation: 'ready' });
    context.mock.timers.tick(0); await settle(); assert.equal(appendCalls, before + 1);
    log.recordExecutionLog({ category: 'app', phase: 'info', operation: 'ready' });
    dispose(); context.mock.timers.tick(30000); await settle(); assert.equal(appendCalls, before + 1);
  } finally { unsubscribe(); failAppend = false; dispose(); await log.flushExecutionLogs(); }
});
