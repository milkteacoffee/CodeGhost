import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { verifyIsolatedCandidate } from '../src/api/subAgentVerification.ts';

const zero = { paths: [], total: 0, complete: true };
const base = { text: 'fixture candidate', thinking: '', providerId: 'qwen', model: 'fixture',
  usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0,
  switched: false, toolCalls: 1, rejectedCalls: 0, mutated: true };
const options = { providerId: 'qwen', model: 'fixture', workspacePath: 'D:/fixture-candidate',
  mode: 'fullauto', subAgentPaths: ['sum.mjs'], allowedTools: ['batch_replace'], subAgentVerificationAllowed: true };
let calls;
let checks;
let responses;
let events;
beforeEach(() => {
  calls = [];
  events = [];
  checks = [{ label: 'fixture test', cmd: 'node', args: ['verify.mjs'], source: 'explicit fixture' }];
  responses = [{ success: true, exit_code: 0, stdout: '', stderr: '', workspace_changes: zero }];
  const invoke = async (command, args) => {
    calls.push({ command, args });
    if (command === 'discover_project_checks') return checks;
    if (command === 'begin_run_access') {
      assert.equal(args.request.executionMode, 'fullauto');
      assert.equal(args.request.workspacePath, options.workspacePath);
      return 'a'.repeat(64);
    }
    if (command === 'revoke_run_access') { assert.equal(args.grant, 'a'.repeat(64)); return; }
    if (command === 'prepare_command') {
      assert.deepEqual(args.request.executionMode, { grant: 'a'.repeat(64) });
      return { ticket: 'b'.repeat(64), directory: options.workspacePath, environment: '测试宿主' };
    }
    if (command === 'discard_command') { assert.equal(args.ticket, 'b'.repeat(64)); return; }
    assert.equal(command, 'exec_command');
    assert.equal(args.commandTicket, 'b'.repeat(64));
    assert.deepEqual(args.executionMode, { grant: 'a'.repeat(64) });
    return responses.shift();
  };
  globalThis.window = { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } };
});
const run = (extra = {}, result = {}) => verifyIsolatedCandidate({ ...base, ...result }, {
  ...options, onToolCall: (call, outcome) => events.push({ call, outcome }), ...extra,
});

for (const result of [{ mutated: false }, { verification: { status: 'passed' } },
  { verification: { status: 'failed' } }, { stalled: true }, { budgetExhausted: true },
  { rejectedCalls: 1 }, { planIncomplete: true }]) {
  test('已有执行边界不重复验证：' + JSON.stringify(result), async () => {
    const candidate = { ...base, ...result };
    assert.equal(await verifyIsolatedCandidate(candidate, options), candidate);
    assert.equal(calls.length, 0);
  });
}
for (const extra of [{ subAgentVerificationAllowed: false }, { allowedTools: ['exec_command'] }, { allowedTools: undefined }]) {
  test('验证授权与工具边界保持：' + JSON.stringify(extra), async () => {
    await run(extra);
    assert.deepEqual(calls.map(item => item.command), extra.allowedTools === undefined && extra.subAgentVerificationAllowed !== false
      ? ['discover_project_checks', 'begin_run_access', 'prepare_command', 'exec_command', 'revoke_run_access', 'discard_command'] : []);
  });
}
for (const count of [0, 5]) {
  test('没有检查或超出上限保持待验证：' + count, async () => {
    checks = Array.from({ length: count }, () => checks[0]);
    const result = await run();
    assert.equal(result.verification.status, 'not-run');
    assert.equal(calls.length, 1);
  });
}
for (const decision of ['reject', 'approve', 'approve-all', undefined]) {
  test('强制审批结果：' + decision, async () => {
    const result = await run({ permissionPolicy: { version: 1, allow: [], deny: [], ask: [{ tool: 'exec_command' }] },
      onApprovalRequest: decision === undefined ? undefined : async () => decision });
    const allowed = decision === 'approve' || decision === 'approve-all';
    assert.equal(result.rejectedCalls, allowed ? 0 : 1);
    assert.equal(events.length, allowed ? 1 : 0);
    assert.deepEqual(calls.slice(-2).map(item => item.command), ['revoke_run_access', 'discard_command']);
    if (allowed) assert.equal(events[0].outcome.verification.status, 'passed');
  });
}
test('deny在fullauto仍拒绝且不请求审批或执行命令', async () => {
  await assert.rejects(run({ permissionPolicy: { version: 1, allow: [], ask: [], deny: [{ tool: 'exec_command' }] },
    onApprovalRequest: async () => assert.fail('禁止操作不能询问升级') }));
  assert.equal(calls.length, 1);
});
test('签发期间取消时只撤销一次，不再准备命令', async () => {
  const controller = new AbortController();
  const original = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (name, args) => {
    const value = await original(name, args);
    if (name === 'begin_run_access') controller.abort(new Error('stop during grant'));
    return value;
  };
  await assert.rejects(run({ signal: controller.signal }), error => error === controller.signal.reason);
  assert.deepEqual(calls.map(item => item.command), ['discover_project_checks', 'begin_run_access', 'revoke_run_access']);
});

test('审批期间取消必须等待唯一撤销回执，并保留迟到失败与原始中断', async () => {
  const controller = new AbortController();
  const original = window.__TAURI_INTERNALS__.invoke;
  const failure = new Error('revocation failed');
  const pending = Promise.withResolvers();
  window.__TAURI_INTERNALS__.invoke = async (name, args) => {
    const value = await original(name, args);
    if (name === 'revoke_run_access') return pending.promise;
    return value;
  };
  const checking = run({ signal: controller.signal,
    permissionPolicy: { version: 1, allow: [], deny: [], ask: [{ tool: 'exec_command' }] },
    onApprovalRequest: async () => {
      controller.abort(new Error('stop during approval'));
      setImmediate(() => pending.reject(failure));
      return 'approve';
    },
  });
  await assert.rejects(checking, error => {
    assert.match(error.message, /授权撤销未确认/);
    assert.deepEqual(error.cause.errors, [controller.signal.reason, failure]);
    return true;
  });
  assert.deepEqual(calls.map(item => item.command),
    ['discover_project_checks', 'begin_run_access', 'prepare_command', 'revoke_run_access', 'discard_command']);
  assert.equal(events.length, 0);
});

test('预先取消保留原始原因，零命令', async () => {
  const parent = new AbortController();
  parent.abort('fixture stop');
  await assert.rejects(run({ signal: parent.signal }), error => error === parent.signal.reason);
  assert.equal(calls.length, 1);
});
for (const payload of [{ success: false, exit_code: null, cancelled: true },
  { success: true }, { success: false, exit_code: 1 }]) {
  test('执行未完成或失败不标绿且停止后续检查：' + JSON.stringify(payload), async () => {
    checks.push({ ...checks[0], args: ['other.mjs'] });
    responses = [{ stdout: '', stderr: 'fixture failure', workspace_changes: zero, ...payload }];
    const result = await run();
    assert.equal(result.verification.status, payload.exit_code === 1 ? 'failed' : 'not-run');
    assert.equal(events.length, 1);
    assert.equal(events[0].outcome.verification.status, result.verification.status);
    assert.deepEqual(calls.map(item => item.command), ['discover_project_checks', 'begin_run_access', 'prepare_command', 'exec_command', 'revoke_run_access', 'discard_command']);
  });
}
