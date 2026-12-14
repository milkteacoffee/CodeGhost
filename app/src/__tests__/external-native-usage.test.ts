import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeUsage, nativeUsageObservation } from '../api/externalNativeUsage';
import { externalAgentUsage, restoreExternalUsageHistory, externalUsageRuns, observeExternalAgentUsage } from '../api/externalAgentUsage';
const native = () => ({ runId: 'a'.repeat(32), kind: 'codex' as const, projectDigest: 'b'.repeat(64), startedAt: 1,
  samples: 2, inputTokens: 200, readTokens: 180, writeTokens: null, outputTokens: 10,
  invalidEvents: 0, omittedLines: 0, streamLimited: false, stdoutComplete: true, exitObserved: true, exitCode: 0 });

test('原生完整流观察优先于尾部省略；回执和存储完整性独立展示', () => {
  const row = native(); const run = { runId: row.runId, probe: false, timedOut: false, outputOmitted: true,
    snapshot: { running: false, exit_code: 0, stdout: '', stderr: '' }, usage: row, usagePersisted: false };
  const value = externalAgentUsage('codex', run)!;
  assert.equal(value.scope, 'native-stdout'); assert.equal(value.inputTokens, 200); assert.equal(value.partial, false); assert.equal(value.persisted, false);
  assert.equal(externalAgentUsage('claude', run), undefined);
  assert.equal(externalAgentUsage('codex', { ...run, runId: 'different' }), undefined);
  assert.equal(externalAgentUsage('codex', { ...run, usage: { ...row, readTokens: 201 } }), undefined);
});

test('无有效用量保持未知，损坏字段和不完整回执不伪装零缓存', () => {
  const row = native(); assert.equal(nativeUsageObservation({ ...row, samples: 0 }, true), undefined);
  assert.equal(nativeUsageObservation({ ...row, stdoutComplete: false }, true)!.partial, true);
  assert.equal(nativeUsageObservation({ ...row, invalidEvents: 1 }, true)!.partial, true);
  assert.equal(nativeUsageObservation({ ...row, exitCode: 137 }, true)!.partial, true);
  const value = nativeUsageObservation({ ...row, readTokens: null, outputTokens: null }, true)!;
  assert.equal(value.readTokens, undefined); assert.equal(value.outputTokens, undefined);
  for (const patch of [{ readTokens: -1 }, { kind: 'kimi' }, { samples: 4097 }, { invalidEvents: 100001 }, { exitObserved: false }, { projectDigest: 'bad' }, { inputTokens: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal(nativeUsage({ ...row, ...patch }), undefined);
  }
});

test('持久窗口恢复不重复累计轮询，损坏历史保留当前观察', () => {
  const row = native(); const raw = { version: 1, runs: [row, { ...row, runId: 'c'.repeat(32), samples: 0, inputTokens: 0, readTokens: null, outputTokens: null, stdoutComplete: false, exitObserved: false, exitCode: null }], omitted: 3 };
  restoreExternalUsageHistory(raw); restoreExternalUsageHistory(raw);
  const snapshot = externalUsageRuns.getSnapshot(); assert.equal(snapshot.runs.length, 1); assert.equal(snapshot.runs[0].observation.inputTokens, 200);
  assert.equal(snapshot.runs[0].observation.persisted, true); assert.equal(snapshot.unreported, 1); assert.equal(snapshot.omitted, 3);
  assert.throws(() => restoreExternalUsageHistory({ ...raw, runs: [row, row] })); assert.equal(externalUsageRuns.getSnapshot(), snapshot);
});

test('历史窗口已淘汰的旧内存观察不复活或覆盖较新的32次运行', () => {
  const old={...native(),runId:'e'.repeat(32)};
  observeExternalAgentUsage('codex',{runId:old.runId,probe:false,timedOut:false,usage:old,usagePersisted:true,
    snapshot:{running:false,exit_code:0,stdout:'',stderr:''}});
  const rows=Array.from({length:32},(_,index)=>({...native(),runId:index.toString(16).padStart(32,'0'),startedAt:10+index}));
  restoreExternalUsageHistory({version:1,runs:rows,omitted:7});
  const snapshot=externalUsageRuns.getSnapshot();assert.equal(snapshot.runs.length,32);assert.equal(snapshot.omitted,7);
  assert.equal(snapshot.runs.some(row=>row.runId===old.runId),false);assert.deepEqual(snapshot.runs.map(row=>row.runId),rows.map(row=>row.runId));
});
