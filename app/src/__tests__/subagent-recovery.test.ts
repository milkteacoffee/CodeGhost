import assert from 'node:assert/strict';
import test from 'node:test';
import { createSubAgentOutcomes, subAgentCompletionError } from '../api/subAgentOutcomes';
import { subAgentRecovery, DEFAULT_SUB_AGENT_PARALLEL, DEFAULT_SUB_AGENT_WRITE_PARALLEL } from '../api/subAgentRecovery';
import type { SubAgentTask } from '../api/subAgents';
import { createContinuationTracker } from '../api/continuationState';
const task: SubAgentTask = { id: 'read-1', title: '读取说明', instruction: '只读查证接口', workspacePath: 'D:/fixture', status: 'failed', error: 'connection reset' };

test('失败阶段分类保留写入、停止、取消与预算边界，默认并发3/2', () => {
  assert.equal(DEFAULT_SUB_AGENT_PARALLEL, 3); assert.equal(DEFAULT_SUB_AGENT_WRITE_PARALLEL, 2);
  assert.equal(subAgentRecovery(task).action, 'parent-read-only');
  assert.equal(subAgentRecovery({ ...task, paths: ['a.ts'] }).action, 'inspect-candidate');
  assert.equal(subAgentRecovery({ ...task, stopFailureSourceTaskId: 'other' }).action, 'wait-for-stop');
  for (const error of ['预算不足', '401 authentication', '权限不足', '已停止']) assert.equal(subAgentRecovery({ ...task, error }).action, 'hold');
  assert.equal(subAgentRecovery({ ...task, status: 'cancelled' }).action, 'hold');
  assert.equal(subAgentRecovery({ ...task, status: 'blocked' }).action, 'hold');
  assert.equal(subAgentRecovery({ ...task, status: 'completed' }).action, 'none');
  assert.equal(subAgentRecovery({ ...task, error: undefined }).action, 'parent-read-only');
  assert.equal(subAgentRecovery({ ...task, stopFailure: 'stop pending' as any }).action, 'wait-for-stop');
  assert.equal(subAgentRecovery({ ...task, result: { mutated: true } as any }).action, 'inspect-candidate');
  assert.equal(subAgentRecovery({ ...task, result: { budgetExhausted: true } as any }).action, 'hold');
});
test('主任务须用失败之后的成功只读证据接手，原失败不改写', () => {
  const ledger = createSubAgentOutcomes();
  const read = { name: 'read_file', arguments: { path: 'README.md' } };
  ledger.observeParent(read, { success: true, result: 'old' }, 'old');
  ledger.observe([task]); assert.equal(ledger.incomplete(), true);
  assert.equal(ledger.recover('read-1', ['old'], '旧证据不可用').success, false);
  ledger.observeParent({ name: 'write_file', arguments: {} }, { success: true }, 'write');
  ledger.observeParent(read, { success: false }, 'failed');
  ledger.observeParent(read, { success: true, cache: { hit: true, reference: 'old' } }, 'cache');
  for (const id of ['write','failed','cache','invented']) assert.equal(ledger.recover('read-1', [id], '不能伪造').success, false);
  ledger.observeParent(read, { success: true, result: 'current' }, 'fresh');
  assert.equal(ledger.recover('read-1', ['fresh'], '').success, false);
  const result = ledger.recover('read-1', ['fresh'], '接口已查证，尚无运行验证');
  assert.equal(result.success, true); assert.equal(result.result.originalError, 'connection reset');
  assert.equal(task.status, 'failed'); assert.equal(ledger.incomplete(), false);
  assert.equal(ledger.recover('read-1', ['fresh'], '不可重复').success, false);
  const continuation = createContinuationTracker('session', task.workspacePath);
  continuation.subAgent(task);
  continuation.observe({ name: 'dispatch_subagents', arguments: { tasks: [{ id: task.id, instruction: task.instruction }] } },
    { success: false, result: { tasks: [{ id: task.id, status: 'failed' }] } }, false);
  continuation.observe({ name: 'complete_subagent_recovery', arguments: { task_id: task.id } }, result, false);
  assert.deepEqual(continuation.snapshot().subAgents, []);
  assert.deepEqual(continuation.snapshot().dispatchFailures, []);
});
test('可靠完成必须有工具与验证证据，重试可消除同合同债务且不能接受伪造接手', () => {
  const result = { text: 'done', thinking: '', providerId: 'fixture', model: 'fixture', usage: { inputTokens: 1, outputTokens: 1 },
    usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: false };
  assert.match(subAgentCompletionError(undefined)!, /缺少执行结果/);
  assert.equal(subAgentCompletionError(result), undefined);
  for (const extra of [{ stalled: true }, { commandIncomplete: true }, { toolCalls: 0 }, { successfulToolCalls: undefined },
    { successfulToolCalls: 0 }, { mutated: true }, { mutated: true, verification: { status: 'failed' as const } }]) {
    assert.ok(subAgentCompletionError({ ...result, ...extra }));
  }
  assert.equal(subAgentCompletionError({ ...result, mutated: true, verification: { status: 'passed' } }), undefined);
  const ledger = createSubAgentOutcomes(); ledger.observe([task]);
  for (const receipt of [{ success: false }, { success: true, result: { recoveredBy: 'parent' } },
    { success: true, result: { recoveredBy: 'parent', recoveryIdentity: ledger.snapshot()[0], evidence: [] } }]) ledger.acceptRecovery(receipt);
  assert.equal(ledger.incomplete(), true);
  ledger.observe([{ ...task, status: 'completed', result }]); assert.equal(ledger.incomplete(), false);
  ledger.observe([{ ...task, paths: ['b.ts', 'a.ts'], dependsOn: ['x', 'y'], agentProfileId: 'profile' }]);
  assert.equal(ledger.incomplete(), true);
});
test('写候选或授权失败不能通过接手完成回执解除', () => {
  for (const failed of [{ ...task, paths: ['a.ts'] }, { ...task, error: '预算不足' }, { ...task, status: 'cancelled' as const }]) {
    const ledger = createSubAgentOutcomes(); ledger.observe([failed]);
    ledger.observeParent({ name: 'read_file', arguments: {} }, { success: true }, 'fresh');
    assert.equal(ledger.recover(failed.id, ['fresh'], '不能升级').success, false); assert.equal(ledger.incomplete(), true);
  }
  const changed = createSubAgentOutcomes(); changed.observe([task]);
  changed.observe([{ ...task, status: 'cancelled' }]);
  changed.observeParent({ name: 'read_file', arguments: {} }, { success: true }, 'fresh');
  assert.equal(changed.recover(task.id, ['fresh'], '取消后不可沿用旧接手资格').success, false);
  assert.equal(changed.incomplete(), true);
});
