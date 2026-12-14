import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchSubAgentBudget } from '../api/subAgentExecutionBudget';
import { SubAgentScheduler } from '../api/subAgents';
import type { AgentRunResult } from '../api/agentTypes';

test('提交和累计墙钟以宿主观察为准，验证前复查不能漏过最后一次超限', async () => {
  let commits = 0;
  const watch = await watchSubAgentBudget({ maximumMs: 10000, maximumCommits: 2 }, async () => ({ commits, elapsedMs: 5 }));
  try {
    assert.equal(watch.signal.aborted, false);
    commits = 3;
    await assert.rejects(watch.verify(), /SUBAGENT_BUDGET_EXCEEDED/);
    assert.equal(watch.signal.aborted, true);
  } finally { await watch.finish(); }
  const expired = await watchSubAgentBudget({ maximumMs: 10, maximumCommits: 2 }, async () => ({ commits: 0, elapsedMs: 10 }));
  assert.equal(expired.signal.aborted, true); await expired.finish();
});

test('观察失败与父级取消不会默认放行，结束等待在途检查', async () => {
  const invalid = await watchSubAgentBudget({ maximumMs: 10, maximumCommits: 2 }, async () => { throw new Error('host unavailable'); });
  assert.equal(invalid.signal.aborted, true); await invalid.finish();
  const parent = new AbortController(); parent.abort(new Error('cancelled'));
  let observed = 0;
  const cancelled = await watchSubAgentBudget({ maximumMs: 10, maximumCommits: 2 }, async () => { observed++; return { commits: 0, elapsedMs: 0 }; }, parent.signal);
  assert.equal(observed, 0); assert.equal(cancelled.signal.aborted, true); await cancelled.finish();
});

test('预算参数拒绝零、无穷与超过可信上限', async () => {
  for (const maximumMs of [0, NaN, Infinity, 3600001]) {
    await assert.rejects(watchSubAgentBudget({ maximumMs, maximumCommits: 1 }, async () => ({ commits: 0, elapsedMs: 0 })));
  }
  assert.throws(() => new SubAgentScheduler({ maximumTaskCommits: 0 }));
  assert.throws(() => new SubAgentScheduler({ maximumTaskMs: Infinity }));
});

test('时间超限等执行器确认结束后才返回失败并阻断依赖', async () => {
  let stopped = false;
  const result: AgentRunResult = { providerId: 'qwen', model: 'fixture', text: 'fixture', thinking: '',
    usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: false };
  const scheduler = new SubAgentScheduler({ maximumTaskMs: 20, maximumTaskCommits: 2,
    executor: async (_instruction, options) => {
      assert.equal(options.subAgentExecutionBudget?.maximumCommits, 2);
      await new Promise<void>(resolve => { if (options.signal?.aborted) resolve(); else options.signal?.addEventListener('abort', () => resolve(), { once: true }); });
      await Promise.resolve(); stopped = true; return result;
    } });
  scheduler.addTasks([{ id: 'one', title: 'first', instruction: 'fixture', workspacePath: 'D:/fixture' },
    { id: 'two', title: 'dependent', instruction: 'fixture', workspacePath: 'D:/fixture', dependsOn: ['one'] }]);
  const tasks = await scheduler.run(() => ({ providerId: 'qwen', model: 'fixture' }));
  assert.equal(stopped, true); assert.equal(tasks[0].status, 'failed');
  assert.match(tasks[0].error ?? '', /SUBAGENT_BUDGET_EXCEEDED/); assert.equal(tasks[1].status, 'blocked');
});

test('停止轮询后仍保留父级取消，直到所有收尾结束', async () => {
  const parent = new AbortController();
  const watch = await watchSubAgentBudget({ maximumMs: 10000, maximumCommits: 2 }, async () => ({ commits: 0, elapsedMs: 1 }), parent.signal);
  await watch.stopInspection(); parent.abort(new Error('cancel merge'));
  assert.equal(watch.signal.aborted, true); await watch.finish();
});
