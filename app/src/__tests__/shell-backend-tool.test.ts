import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { commandRecoveryBlocked, commandNoMatches } from '../api/commandOutcome';
import { inspectVerificationResult } from '../api/commandVerificationEvidence';
import type { ToolResult } from '../api/tools';

test('审批只显示本次宿主返回的限制，不包含命令凭据或伪造的额外字段', async () => {
  const { commandApproval, processApproval } = await import('../api/commandBoundary');
  assert.match(processApproval('启动服务').summary, /不经过命令沙箱[\s\S]+不限制出站/);
  const ticket = 'a'.repeat(64);
  const render = (kind: string, timeoutSecs = 9) => commandApproval({
    ticket, environment: '测试宿主', directory: 'D:/project/tests',
    boundary: { kind, root: 'D:/project', timeoutSecs, secret: 'synthetic-secret' },
  } as unknown as import('../api/terminal').CommandIntent, '运行测试').summary;
  for (const kind of ['appContainer', 'container', 'local', 'unrestricted', 'node']) {
    const line = render(kind);
    assert.match(line, /D:\/project\/tests/);
    assert.match(line, /9 秒/);
    for (const label of ['目录', '网络', '凭据', '进程']) assert.ok(line.includes(label));
    assert.ok(!line.includes(ticket) && !line.includes('synthetic-secret'));
    if (kind === 'container' || kind === 'appContainer') {
      assert.match(line, /128.*512 MiB/);
      assert.match(line, /禁止直接联网/);
      assert.match(line, /D:\/project(?!\/tests)/);
    } else {
      assert.match(line, /不限制出站/);
      assert.doesNotMatch(line, /禁止直接联网|512 MiB/);
    }
  }
  assert.match(render('container'), /不回退本机/);
  assert.match(render('unrestricted'), /本轮授权/);
  for (const line of [render('invented'), render('container', 0), render('appContainer', 601)]) {
    assert.match(line, /均未核实/);
    assert.doesNotMatch(line, /禁止直接联网|512 MiB/);
  }
});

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
