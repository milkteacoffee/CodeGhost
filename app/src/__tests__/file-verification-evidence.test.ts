import assert from 'node:assert/strict';
import test from 'node:test';
import { fileVerificationEvidence, fileVerificationStatus } from '../api/verificationScope';
import type { VerificationRecord } from '../data/types';

const version = { fingerprint: 'a'.repeat(64), files: 2, scope: 'non-ignored-workspace' as const,
  capturedAt: 1, runtimeId: 'b'.repeat(64), environmentFingerprint: 'c'.repeat(64), mutationRevision: 'd'.repeat(64) };
const record: VerificationRecord = { status: 'passed', exitCode: 0, codeVersion: version,
  evidenceScope: { runId: 'run', paths: ['src/a.ts'], basis: 'approved-plan', recordedAt: new Date().toISOString() } };

test('逐文件验证拒绝非零退出、缺失运行凭据和互相矛盾的测试结果', () => {
  assert.equal(fileVerificationStatus('src/a.ts', record, version), 'valid');
  for (const patch of [{ exitCode: 1 }, { exitCode: null }, { exitCode: undefined }, { testFailureCount: 2 },
    { evidenceScope: { ...record.evidenceScope!, runId: '' } }, { evidenceScope: { ...record.evidenceScope!, recordedAt: 'invalid' } }]) {
    assert.notEqual(fileVerificationStatus('src/a.ts', { ...record, ...patch }, version), 'valid');
  }
});

test('旧记录与当前版本同时缺环境或宿主信息也不能互相证明有效', () => {
  const linked = { ...version, branchUnverified: true };
  const result = fileVerificationEvidence('src/a.ts', { ...record, codeVersion: linked }, linked);
  assert.equal(result.status, 'stale');
  assert.match(result.detail, /分支/);
  for (const field of ['runtimeId', 'environmentFingerprint', 'mutationRevision'] as const) {
    const partial = { ...version, [field]: undefined };
    assert.equal(fileVerificationStatus('src/a.ts', { ...record, codeVersion: partial }, partial), 'stale');
  }
});

test('畸形的历史凭据保留未验证状态，提示中不展示命令和私有参数', () => {
  for (const patch of [{ checks: 'broken' }, { checks: [null] }, { evidenceScope: { ...record.evidenceScope, runId: 1 } },
    { codeVersion: { ...version, fingerprint: [version.fingerprint] } }]) {
    const input = { ...record, ...patch } as unknown as VerificationRecord;
    assert.notEqual(fileVerificationStatus('src/a.ts', input, version), 'valid');
  }
  const changed = { ...version, environmentFingerprint: 'e'.repeat(64) };
  const result = fileVerificationEvidence('src/a.ts', { ...record, command: 'test --private-argument' }, changed);
  assert.equal(result.status, 'stale');
  assert.match(result.detail, /检查环境已变化/);
  assert.doesNotMatch(result.detail, /private-argument/);
});

test('平台发现的工作区检查不能关联绝对路径、父目录、空段和伪造范围', () => {
  const scope = { ...record.evidenceScope!, basis: 'platform-discovery' as const, paths: ['.'] };
  const platform = { ...record, platformChecks: true as const, evidenceScope: scope };
  assert.equal(fileVerificationStatus('src/a.ts', platform, version), 'valid');
  for (const path of ['../other', '/root', 'D:/src/a.ts', 'a/./x', 'x//y', '.', 'a\u0000b']) {
    assert.equal(fileVerificationStatus(path, { ...platform, evidenceScope: { ...scope, paths: ['.', path] } }, version), 'unknown');
  }
  assert.notEqual(fileVerificationStatus('src/a.ts', { ...platform, platformChecks: undefined }, version), 'valid');
});
