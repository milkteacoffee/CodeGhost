import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { commandRecoveryBlocked, commandNoMatches } from '../api/commandOutcome';
import { inspectVerificationResult } from '../api/commandVerificationEvidence';
import type { ToolResult } from '../api/tools';

test('容器未知结果沿用任务日志与验证债务，不自动重试或伪造通过', async () => {
  const storage = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
  let count = 0;
  const invoke = createPersistentKvFixture(async command => {
    if (command === 'exec_command') { count++; return { success: false, sandboxed: true, outcome_unknown: true, stdout: '', stderr: '容器结果未知', exit_code: null }; }
    throw new Error('Unexpected command ' + command);
  });
  (globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
  const { executeTool } = await import('../api/tools');
  const result = await executeTool({ name: 'exec_command', arguments: { cmd: '/bin/sh', args: ['-c', 'synthetic'] } }, { workspacePath: 'D:/fixture-shell-backend', sessionId: 'container-outcome' });
  assert.equal(count, 1); assert.equal(result.success, false); assert.equal(result.outcomeUnknown, true);
  assert.equal(commandRecoveryBlocked(result), true); assert.equal(inspectVerificationResult(result).passed, false);
  const malformed: ToolResult = { ...result, success: true, result: { ...result.result, success: true, exit_code: 0 } };
  assert.equal(inspectVerificationResult(malformed).passed, false);
  assert.equal(commandNoMatches({ name: 'exec_command', arguments: { cmd: 'rg', args: ['x'] } }, { ...result.result, exit_code: 1, stderr: '', workspace_changes: { total: 0, paths: [], complete: true } }), false);
});
