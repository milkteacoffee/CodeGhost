import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectCommandObservation, inspectVerificationResult } from '../api/commandVerificationEvidence';
import { restoreCommandFileEvidence } from '../api/commandFileEvidence';
import { collectTaskArtifacts } from '../api/artifacts';
import { restoreActivity } from '../api/activityPersistence';
import { createActivityStore } from '../api/agentActivity';
import { verificationProblem } from '../api/verificationPresentation';

test('真实失败、平台输出异常和环境未启动使用不同文案', () => {
  assert.equal(verificationProblem({ status: 'failed', exitCode: 1 }).title, '项目检查未通过');
  assert.equal(verificationProblem({ status: 'failed', exitCode: 0, testFailureCount: 1 }).title, '项目检查未通过');
  assert.equal(verificationProblem({ status: 'failed', exitCode: 0 }).title, '检查结果未完整返回');
  assert.equal(verificationProblem({ status: 'not-run', failureKind: 'environment' }).title, '检查环境待恢复');
  assert.match(verificationProblem({ status: 'not-run', diagnosticPreview: ['工作区变化观察不完整'] }).title, /文件检测未完成/);
  assert.equal(verificationProblem({ status: 'not-run' }).title, '当前文件待验证');
});

test('扫描资源限制保留具体原因，命令零退出不冒充已验证', () => {
  const changes = { paths: [], total: 0, complete: false, reason: '命令前：工作区文件检测达到读取量上限' };
  assert.equal(restoreCommandFileEvidence(changes)?.reason, changes.reason);
  assert.match(inspectCommandObservation(changes).diagnostic!, /命令前.*读取量上限/);
  const result = inspectVerificationResult({ success: true, result: {
    success: true, exit_code: 0, stdout: '', stderr: '', workspace_changes: changes,
  } });
  assert.equal(result.check?.status, 'not-run');
  assert.match(result.check?.diagnosticPreview?.[0] ?? '', /读取量上限/);
  assert.equal(inspectVerificationResult({ success: false, error: '真实断言失败', result: {
    success: false, exit_code: 1, workspace_changes: changes,
  } }).check?.status, 'failed');
});

test('缺失、矛盾和历史回执保持未知，原因文本有界并脱敏', () => {
  assert.equal(inspectCommandObservation(undefined).status, 'unavailable');
  assert.equal(inspectCommandObservation({ paths: [], total: 0, complete: true, reason: '失败' }).status, 'unavailable');
  assert.ok((restoreCommandFileEvidence({ paths: [], total: 0, complete: false, reason: 'x'.repeat(2000) })?.reason?.length ?? 0) <= 500);
  assert.equal(restoreCommandFileEvidence({ paths: [], total: 0, complete: false })?.reason, undefined);
});

test('执行、持久化恢复和成果摘要都保留扫描原因，重复提示合并且不伪造失败', () => {
  const store = createActivityStore();
  const handle = store.begin('scan-fixture', 'D:/fixture');
  const write = { name: 'write_file', arguments: { path: 'src/demo.ts', content: 'fixture' } };
  handle.toolStarted(write); handle.toolFinished(write, { success: true, result: { success: true } });
  for (let i = 0; i < 3; i++) {
    const call = { name: 'exec_command', arguments: { cmd: 'node', args: ['--check', 'src/demo.ts'] } };
    handle.toolStarted(call); handle.toolFinished(call, { success: true, result: {
      success: true, exit_code: 0, workspace_changes: { paths: [], total: 0, complete: false,
        reason: '命令后：工作区文件检测达到时间上限' },
    } });
  }
  handle.finish('attention', '待核对');
  const activity = restoreActivity(JSON.parse(JSON.stringify(store.get('scan-fixture'))));
  assert.ok(activity);
  assert.equal(activity.entries.filter(entry => entry.commandFiles?.reason?.includes('时间上限')).length, 3);
  const artifacts = collectTaskArtifacts({ activity });
  const scans = artifacts.filter(artifact => artifact.id.startsWith('attempt:command:scan:'));
  assert.equal(scans.length, 1);
  assert.match(scans[0].detail!, /时间上限.*共 3 次/);
  assert.equal(scans[0].status, 'pending');
  assert.ok(artifacts.filter(artifact => artifact.kind === 'attempt').every(artifact => artifact.status === 'pending'));
  assert.ok(!artifacts.some(artifact => artifact.kind === 'change' && artifact.status === 'ok'));
});
