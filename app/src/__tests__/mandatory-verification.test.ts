import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enforceVerificationGate, mayWriteWorkspace, pendingProjectChecks } from '../api/mandatoryVerification';
import type { VerificationRecord } from '../data/types';
import type { WorkspaceCodeVersion } from '../api/workspaceVersion';
import { automaticVerificationCalls } from '../api/automaticVerification';
import { verificationDiscoverySummary } from '../api/verification';
import { createVerificationState } from '../api/verificationState';
import { verificationIdentity } from '../api/verificationIdentity';
const version: WorkspaceCodeVersion = { fingerprint: 'a'.repeat(64), runtimeId: 'b'.repeat(64), environmentFingerprint: 'c'.repeat(64),
  mutationRevision: 'd'.repeat(64), files: 4, capturedAt: 1, scope: 'non-ignored-workspace' };
const call = { name: 'exec_command', arguments: { cmd: 'npm', args: ['run', 'test'], cwd: 'D:/fixture', verification: true } };
const check: VerificationRecord = { status: 'passed', cmd: 'npm', args: ['run', 'test'], cwd: 'D:/fixture', exitCode: 0, codeVersion: version };
const scope = { runId: 'run', paths: ['src/a.ts', 'src/b.ts'] };
const gate = (record: VerificationRecord | undefined = check, current: WorkspaceCodeVersion | undefined = version) => enforceVerificationGate('D:/fixture', [call], record, current, scope);

test('收尾仅补齐缺少同版本成功证据的项目命令，不重复局部检查', () => {
  const lint = { ...call, arguments: { ...call.arguments, args: ['run', 'lint'] } };
  const required = [call, lint];
  const current = enforceVerificationGate('D:/fixture', required, check, version, scope);
  assert.deepEqual(pendingProjectChecks(required, current, 'D:/fixture'), [lint]);
  assert.deepEqual(pendingProjectChecks([call], gate(), 'D:/fixture'), []);
  for (const stale of [{...current, codeVersion: undefined}, {...current, codeVersion: {...version, runtimeId:'0'.repeat(64)}},
    {...current, platformChecks: undefined}, gate({...check, exitCode: 1})]) {
    assert.deepEqual(pendingProjectChecks(required, stale, 'D:/fixture'), required);
  }
});

test('检查发现有省略时不冻结部分合同，模型与门禁均保留未验证', () => {
  const checks = [{ cmd: 'npm', args: ['test'], source: 'package.json', label: 'test' }];
  for (const report of [{ checks, unavailable: [], complete: false, omitted_checks: 2 }, { checks, unavailable: [], omitted_checks: 1 }]) {
    assert.deepEqual(automaticVerificationCalls('D:/fixture', report), []);
    assert.match(verificationDiscoverySummary(report), /discovery_incomplete/);
  }
  assert.equal(automaticVerificationCalls('D:/fixture', { checks, unavailable: [], complete: true, omitted_checks: 0 }).length, 1);
  const missing = { checks, unavailable: [], incomplete_manifests: 1, omitted_checks: 0 };
  assert.deepEqual(automaticVerificationCalls('D:/fixture', missing), []);
  assert.match(verificationDiscoverySummary(missing), /工作区清单不完整/);
  assert.match(verificationDiscoverySummary({ checks, unavailable: [{ check: checks[0] }] }), /environment_missing/);
});

test('宿主合同身份、退出码和当前代码版本全部匹配才通过，并逐文件绑定范围', () => {
  const result = gate(); assert.equal(result.status, 'passed'); assert.equal(result.exitCode, 0);
  assert.equal(result.platformChecks, true); assert.deepEqual(result.evidenceScope?.paths, scope.paths);
  assert.equal(result.evidenceScope?.basis, 'platform-discovery');
});
test('无关的成功命令、缺少退出码或仅模型标记passed不能解除验证债务', () => {
  for (const value of [{ ...check, args: ['run', 'build'] }, { ...check, exitCode: undefined }, { ...check, codeVersion: undefined }]) {
    assert.equal(gate(value).status, 'not-run');
  }
});
test('代码、环境、运行宿主或变更序号漂移都会使旧通过失效', () => {
  for (const field of ['fingerprint', 'runtimeId', 'environmentFingerprint', 'mutationRevision']) {
    assert.equal(gate(check, { ...version, [field]: 'e'.repeat(64) }).status, 'not-run');
  }
  assert.equal(enforceVerificationGate('D:/fixture', [call], check, undefined, scope).status, 'not-run');
});
test('同命令的失败与通过不能互相覆盖，重新执行后才能解除', () => {
  const failure = { ...check, status: 'failed' as const, exitCode: 1 };
  for (const checks of [[failure, check], [check, failure]]) {
    const record = { ...check, platformChecks: true as const, checks };
    assert.equal(gate(record).status, 'failed');
    const state = createVerificationState('D:/fixture', record);
    assert.equal(state.snapshot(0)?.status, 'failed');
    state.observe(call, check, 1);
    assert.equal(gate(state.snapshot(1)).status, 'passed');
  }
  assert.equal(gate({ ...check, checks: [check, check] }).status, 'not-run');
});
test('拒绝互相矛盾的证据，脱敏命令按完整摘要核对', () => {
  const identityDigest = verificationIdentity(check.cmd!, check.args!, check.cwd, 'D:/fixture');
  for (const patch of [{ testFailureCount: 1 }, { failedTests: ['failed'] }, { failureKind: 'environment' as const },
    { identityDigest: '0'.repeat(64) }, { codeVersion: { ...version, files: 7 } }]) {
    assert.equal(gate({ ...check, ...patch }).status, 'not-run');
  }
  const old = { ...version, mutationRevision: undefined };
  assert.equal(gate({ ...check, codeVersion: old }, old).status, 'not-run');
  assert.equal(gate({ ...check, cmd: undefined, args: undefined, cwd: undefined, identityDigest }).status, 'passed');
  const broken = gate();
  broken.checks![0].evidenceScope!.runId = '';
  assert.deepEqual(pendingProjectChecks([call], broken, 'D:/fixture'), [call]);
  assert.equal(gate(broken).status, 'not-run');
  delete broken.checks![0].evidenceScope;
  assert.equal(gate(broken).status, 'not-run');
  const linked = { ...version, branchUnverified: true };
  assert.equal(gate({ ...check, codeVersion: linked }, linked).status, 'not-run');
});
test('全部必需检查均须完成，新增合同不会被已有成功记录掩盖', () => {
  const second = { name: 'exec_command', arguments: { ...call.arguments, args: ['run', 'lint'] } };
  const pending = enforceVerificationGate('D:/fixture', [call, second], check, version, scope);
  assert.equal(pending.status, 'not-run'); assert.equal(pending.checks?.length, 2);
  const result = enforceVerificationGate('D:/fixture', [call, second], { ...check, checks: [check, { ...check, args: ['run', 'lint'] }] }, version, scope);
  assert.equal(result.status, 'passed');
});
test('空合同、环境缺失与未解决的旧检查均保持未完成', () => {
  assert.equal(enforceVerificationGate('D:/fixture', [], check, version, scope).status, 'not-run');
  assert.equal(enforceVerificationGate('D:/fixture', [call], check, version, { ...scope, reason: 'environment missing' }).status, 'not-run');
  assert.equal(gate({ ...check, checks: [check, { ...check, args: ['run', 'lint'], status: 'failed', exitCode: 1 }] }).status, 'failed');
  assert.equal(gate({ ...check, checks: [check, { ...check, args: ['run', 'lint'], codeVersion: undefined }] }).status, 'not-run');
});
test('脚本、MCP、后台进程和电脑写操作进入统一工作区变化观察，纯读取不进入', () => {
  for (const name of ['exec_command', 'start_process', 'process_write_stdin', 'mcp_call_tool', 'mcp_code_mode', 'git_pull']) {
    assert.equal(mayWriteWorkspace({ name, arguments: {} }), true);
  }
  assert.equal(mayWriteWorkspace({ name: 'computer_use', arguments: { action: 'click' } }), true);
  assert.equal(mayWriteWorkspace({ name: 'computer_use', arguments: { action: 'observe' } }), false);
  assert.equal(mayWriteWorkspace({ name: 'read_file', arguments: {} }), false);
});
