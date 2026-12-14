import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acquireWorktreeIntegration } from '../api/worktreeIntegrationLock';
import { verifyIntegratedCandidate } from '../api/subAgentVerification';
import type { AgentRunResult } from '../api/agentTypes';
import { runWriteSubAgentIsolated, SubAgentIsolationError } from '../api/subAgentIsolation';
import { newSubAgentBudget } from '../api/subAgentBudget';
import { getStopUnconfirmed, markStopUnconfirmed } from '../api/executionFailure';

test('同项目集成与复验串行，不同项目不阻塞，取消等待不会泄漏锁', async () => {
  const release = await acquireWorktreeIntegration('D:/fixture');
  let entered = false;
  const second = acquireWorktreeIntegration('d:/FIXTURE/').then(unlock => { entered = true; return unlock; });
  const other = await acquireWorktreeIntegration('D:/other'); other();
  await Promise.resolve(); assert.equal(entered, false); release(); (await second)();
  const held = await acquireWorktreeIntegration('D:/fixture');
  const cancelled = new AbortController(); const pending = acquireWorktreeIntegration('D:/fixture', cancelled.signal);
  cancelled.abort(); held(); await assert.rejects(pending);
  (await acquireWorktreeIntegration('D:/fixture'))();
});

test('完整编排先独立审查再回带，集成实测成功后才清理；失败保留候选', async () => {
  const storage = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
  for (const scenario of ['pass', 'unreported-change', 'review-fail', 'integrated-fail', 'committed-fail', 'completion-error',
    'transport-unknown', 'cleanup-unknown', 'cleanup-cancel', 'rollback-unknown', 'wrong-receipt', 'validation-stop']) {
    const events: string[] = [];
    const workspacePath = 'D:/fixture-' + scenario;
    const controller = new AbortController();
    const version = { fingerprint: 'a'.repeat(64), files: 2, scope: 'non-ignored-workspace', capturedAt: 1 };
    const invoke = async (command: string, args: any = {}) => {
      if (command === 'workspace_code_version') return version;
      if (command === 'discover_project_checks') return [{ label: 'test', cmd: 'node', args: ['check.cjs'], source: 'fixture' }];
      if (command === 'cancel_refactor') throw new Error('synthetic cancellation transport error');
      if (command === 'prepare_command') return { ticket: 'c'.repeat(64), directory: '.', environment: '测试宿主' };
      if (command === 'discard_command') return;
      if (command === 'exec_command') { events.push('validate-parent'); const failed = scenario === 'integrated-fail'
        || ['committed-fail', 'rollback-unknown'].includes(scenario) && events.filter(event => event === 'validate-parent').length === 2;
        if (scenario === 'validation-stop') throw markStopUnconfirmed(new Error('validator not stopped'), { kind: 'git_stop_unconfirmed',
          operation: 'validation', cleanup_timeout_ms: 1, process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: true, kill_error: 'fixture' });
        return { success: !failed, exit_code: failed ? 1 : 0,
        stdout: '', stderr: '', workspace_changes: { paths: [], total: 0, complete: true } }; }
      if (command !== 'refactor_operation') throw new Error('Unexpected orchestration fixture: ' + command);
      const request = args.request; events.push(request.operation);
      if (request.operation === 'begin_isolation') { assert.equal(request.branch_mode, true); return { id: 'fixture-isolation', path: 'D:/candidate', pathIdentity: 'fixture', paths: ['a.ts'], status: 'running' }; }
      if (request.operation === 'inspect_isolation') return { commits: 0, elapsedMs: 1 };
      if (request.operation === 'review_isolated_candidate') return { candidateDigest: 'a'.repeat(64), files: [{ path: 'a.ts', status: 'modified', staged: false, unstaged: true }], skipped: [], content: 'diff fixture', additions: 1, deletions: 0 };
      if (request.operation === 'finish_isolated_candidate') return { id: 'fixture-isolation', status: 'integrated', cleaned: false,
        batch: { id: 'b', label: 'fixture', status: 'committed', changed: ['a.ts'], reverted: [], conflicts: [] } };
      if (request.operation === 'complete_isolation_integration') {
        if (scenario === 'completion-error') throw new Error('CODEGHOST_REFACTOR_ENDED: synthetic completed rejection');
        if (scenario === 'transport-unknown') throw new Error('synthetic lost transport');
        return { id: scenario === 'wrong-receipt' ? 'different-isolation' : 'fixture-isolation', status: 'committed', cleaned: false };
      }
      if (request.operation === 'cleanup_verified_integration') {
        if (scenario === 'cleanup-unknown') throw new Error('synthetic lost cleanup response');
        if (scenario === 'cleanup-cancel') controller.abort();
        return { id: 'fixture-isolation', status: 'merged', cleaned: true };
      }
      if (request.operation === 'rollback_isolation_integration') {
        if (scenario === 'rollback-unknown') throw new Error('synthetic lost rollback response');
        return { id: 'fixture-isolation', status: 'rolled_back', filesPreserved: true };
      }
      if (request.operation === 'retain_isolation') return { id: 'fixture-isolation', status: 'retained' };
      throw new Error('Unexpected operation: ' + request.operation);
    };
    (globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
    const base: AgentRunResult = { providerId: 'qwen', model: 'fixture', text: 'implemented', thinking: '', usage: { inputTokens: 0, outputTokens: 0 },
      usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: true, verification: { status: 'passed' } };
    const budget = newSubAgentBudget();
    const run = runWriteSubAgentIsolated('fixture', { providerId: 'qwen', model: 'fixture', workspacePath, subAgentPaths: ['a.ts'], mode: 'fullauto',
      signal: controller.signal, subAgentBudget: budget, subAgentExecutionBudget: { maximumMs: 10000, maximumCommits: 5 } }, async (_request, options) => {
      if (options.usagePurpose === 'review') { events.push('independent-review'); return { ...structuredClone(base), text: scenario === 'review-fail' ? '[严重] a.ts:1 回归 :: 合成问题' : '未发现问题', mutated: false, verification: undefined }; }
      events.push('implement'); return { ...structuredClone(base), mutated: scenario !== 'unreported-change' };
    });
    if (scenario === 'pass' || scenario === 'unreported-change') {
      const result = await run; assert.equal(result.verification?.status, 'passed');
      assert(events.indexOf('independent-review') < events.indexOf('finish_isolated_candidate'));
      assert(events.indexOf('finish_isolated_candidate') < events.indexOf('validate-parent'));
      assert(events.indexOf('validate-parent') < events.indexOf('complete_isolation_integration'));
      assert.equal(events.filter(event => event === 'validate-parent').length, 2);
      assert(events.lastIndexOf('validate-parent') < events.indexOf('cleanup_verified_integration'));
      assert(!events.includes('retain_isolation'));
    } else {
      const error = await run.then(() => undefined, failure => failure);
      assert(error instanceof SubAgentIsolationError, scenario);
      const unknown = ['transport-unknown', 'cleanup-unknown', 'rollback-unknown', 'wrong-receipt', 'validation-stop'].includes(scenario);
      assert.equal(!!getStopUnconfirmed(error), unknown, scenario);
      assert.equal(events.includes('retain_isolation'), !unknown && scenario !== 'cleanup-cancel', scenario);
      if (['transport-unknown', 'cleanup-unknown', 'wrong-receipt', 'cleanup-cancel', 'validation-stop'].includes(scenario)) {
        assert(!events.includes('rollback_isolation_integration'), scenario);
      }
      if (['committed-fail', 'completion-error', 'rollback-unknown'].includes(scenario)) assert(events.includes('rollback_isolation_integration'), scenario);
      if (['review-fail', 'integrated-fail'].includes(scenario)) assert(!events.includes('complete_isolation_integration'));
      if (scenario === 'review-fail') { assert(!events.includes('finish_isolated_candidate')); assert.equal(error.result?.mutated, false); }
      else { assert.equal(error.result?.mutated, true); assert.match(budget.integrationFailure || '', /停止后续自动回带/); }
    }
  }
});

test('实际集成版本必须重跑，旧候选通过、版本漂移或新失败均不能替代', async () => {
  let changed = false, exit = 0, reads = 0, executions = 0;
  const version = { fingerprint: 'a'.repeat(64), files: 2, scope: 'non-ignored-workspace', capturedAt: 1 };
  const invoke = async (command: string) => {
    if (command === 'workspace_code_version') { reads++; return changed && reads > 1 ? { ...version, fingerprint: 'b'.repeat(64) } : version; }
    if (command === 'discover_project_checks') return [{ label: 'test', cmd: 'node', args: ['check.cjs'], source: 'fixture' }];
    if (command === 'prepare_command') return { ticket: 'c'.repeat(64), directory: '.', environment: '测试宿主' };
    if (command === 'discard_command') return;
    if (command === 'exec_command') { executions++; return { success: exit === 0, exit_code: exit, stdout: '', stderr: exit ? 'fixture failure' : '', workspace_changes: { paths: [], total: 0, complete: true } }; }
    throw new Error('Unexpected fixture: ' + command);
  };
  (globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
  const base: AgentRunResult = { providerId: 'qwen', model: 'fixture', text: 'fixture', thinking: '', usage: { inputTokens: 0, outputTokens: 0 },
    usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: true, verification: { status: 'passed' } };
  const options = { providerId: 'qwen', model: 'fixture', workspacePath: 'D:/fixture', subAgentPaths: ['a.ts'], mode: 'fullauto' as const };
  const passed = await verifyIntegratedCandidate(structuredClone(base), options);
  assert.equal(executions, 1); assert.equal(passed.verification?.status, 'passed');
  assert.equal(passed.verification?.evidenceScope?.basis, 'declared-subtask');
  changed = true; reads = 0;
  assert.equal((await verifyIntegratedCandidate(structuredClone(base), options)).verification?.status, 'not-run');
  changed = false; reads = 0; exit = 1;
  assert.equal((await verifyIntegratedCandidate(structuredClone(base), options)).verification?.status, 'failed');
});
