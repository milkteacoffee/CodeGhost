import assert from 'node:assert/strict';
import test from 'node:test';
import type { FactVersion } from '../api/historyTypes';
import { availableFactChecks, factExport, indexProjectFacts, pendingChecks } from '../api/projectFactChecks';
import { reconcileContinuationVersion } from '../api/continuationVersion';
import { createVerificationState } from '../api/verificationState';
import { enforceVerificationGate } from '../api/mandatoryVerification';
import { automaticVerificationCalls } from '../api/automaticVerification';
import { verificationDigest } from '../api/verificationIdentity';
import { ContinuationCheckpoints } from '../api/continuationCheckpoint';

const root = 'D:/demo';
const version = { fingerprint: 'a'.repeat(64), files: 1, scope: 'non-ignored-workspace' as const, capturedAt: 10,
  runtimeId: 'b'.repeat(64), environmentFingerprint: 'c'.repeat(64), mutationRevision: 'd'.repeat(64) };
const calls = automaticVerificationCalls(root, { checks: ['test','typecheck'].map(name => ({
  cmd: 'npm', args: ['run',name], cwd: root })), unavailable: [] });
const scope = { runId: 'r1', paths: ['src/main.ts'] };
function passed() {
  const state = createVerificationState(root);
  state.expect(calls, 0);
  for (const call of calls) state.observe(call, { status:'passed', exitCode:0, codeVersion:version },0);
  return enforceVerificationGate(root,calls,state.snapshot(0),version,scope);
}
const bindings = availableFactChecks(passed(),root);
const fact = (n: number, slot = 0): FactVersion => ({
  id: 'rule', title: '测试约定', content: '本地检查', reason: '确认', version: n, verified:false,
  source: { kind: 'user', ref: 'desktop-confirmation', check: bindings[slot] },
  state:'active', createdAt:'2026-12-14T00:00:00Z',
});
const seed = { version: 1 as const, sessionId: 's', taskId:'t', workspace:root, edits:[], commands:[],
  verification: passed(), projectFactDigest:verificationDigest('old'), projectFactIndex:indexProjectFacts([fact(1)]) };

test('用户只可绑定有真实成功回执的平台检查，导出不包括内部标识和来源', () => {
  assert.equal(bindings.length,2);
  assert.deepEqual(availableFactChecks({...passed(),codeVersion:{...version,runtimeId:undefined}},root),[]);
  assert.deepEqual(bindings[0].paths,scope.paths);
  assert.deepEqual(availableFactChecks({...passed(),platformChecks:undefined},root),[]);
  assert.deepEqual(availableFactChecks({...passed(), checks:passed().checks?.map(c=>({...c,exitCode:1}))},root),[]);
  assert.deepEqual(availableFactChecks({...passed(), checks:passed().checks?.map(c=>({...c,evidenceScope:undefined}))},root),[]);
  const raw = factExport(fact(2));
  assert.equal(JSON.parse(raw).check,'npm run test');
  assert.ok(!raw.includes(bindings[0].identity) && !raw.includes('desktop-confirmation'));
});

test('保存、重开、修改约定后只重跑关联检查，完整合同在成功前不可通过', async () => {
  const disk = new Map<string,string>();
  const open = async () => {
    const cp = new ContinuationCheckpoints('s',root,{
      async read(key){ return disk.get(key) ?? null; },
      async exchange(key,expected,next){ if ((disk.get(key)??null)!==expected) return {swapped:false};
        disk.set(key,next); return {swapped:true}; },
    });
    await cp.open();return cp;
  };
  const cp = await open();
  cp.enqueue(seed); await cp.flush();
  const reopened = (await open()).restored().state!;
  const next = reconcileContinuationVersion(reopened,version,verificationDigest('new'),indexProjectFacts([fact(2)])).verification!;
  assert.deepEqual(next.checks?.map(c=>c.status),['not-run','passed']);
  const todo = pendingChecks(calls,next,root,version);
  assert.deepEqual(todo,[calls[0]]);
  assert.equal(enforceVerificationGate(root,calls,next,version,scope).status,'not-run');
  const tracker = createVerificationState(root,next);
  tracker.expect(todo,0);
  tracker.observe(todo[0],{ status:'passed',exitCode:0,codeVersion:version },0);
  assert.equal(enforceVerificationGate(root,calls,tracker.snapshot(0),version,scope).status,'passed');
  assert.deepEqual(seed.verification.checks?.map(c=>c.status),['passed','passed']);
});

test('停用只撤销对应回执，重新绑定同时覆盖新旧目标', () => {
  const statuses = (facts: FactVersion[]) => reconcileContinuationVersion(seed,version,undefined,indexProjectFacts(facts))
    .verification?.checks?.map(c=>c.status);
  assert.deepEqual(statuses([]),['not-run','passed']);
  assert.deepEqual(statuses([fact(2,1)]),['not-run','not-run']);
  assert.deepEqual(statuses([fact(2,5)]),['not-run','not-run']);
});

test('约定未变也不能复用缺少依赖记录、运行身份或包含失败的回执', () => {
  for (const patch of [
    { testFailureCount: 1 }, { failedTests: ['broken'] }, { failureKind: 'environment' as const },
    { identityDigest: 'e'.repeat(64) }, { codeVersion: { ...version, files: 2 } },
    { evidenceScope: undefined }, { evidenceScope: { ...passed().evidenceScope!, runId: ' ' } },
    { evidenceScope: { ...passed().evidenceScope!, recordedAt: 'invalid' } },
    { evidenceScope: { ...passed().evidenceScope!, paths: ['../outside'] } },
  ]) {
    const verification = passed();
    verification.checks = verification.checks!.map(row => ({ ...row, ...patch }));
    assert.deepEqual(availableFactChecks(verification, root), []);
    for (const digest of [seed.projectFactDigest, undefined]) {
      const next = reconcileContinuationVersion({ ...seed, verification }, version, digest, indexProjectFacts([fact(2)]));
      assert.equal(next.verification?.status, 'not-run');
      assert.deepEqual(next.verification?.checks?.map(row => row.status), ['not-run', 'not-run']);
    }
  }
  const old = { ...version, mutationRevision: undefined };
  const verification = { ...passed(), codeVersion: old, checks: passed().checks!.map(row => ({ ...row, codeVersion: old })) };
  assert.deepEqual(availableFactChecks(verification, root), []);
  assert.equal(reconcileContinuationVersion({ ...seed, verification }, old, seed.projectFactDigest).verification?.status, 'not-run');
});

test('增删、替换、重复检查时完整复验，顺序变化保留未受影响的回执', () => {
  const partial = reconcileContinuationVersion(seed, version, undefined, indexProjectFacts([fact(2)])).verification!;
  const extra = { ...calls[0], arguments: { ...calls[0].arguments, args: ['run', 'lint'] } };
  for (const list of [[...calls, extra], [calls[1], extra], [calls[1], calls[1]], [calls[1], extra, calls[1]]]) {
    assert.deepEqual(pendingChecks(list, partial, root, version), list);
  }
  assert.deepEqual(pendingChecks([...calls].reverse(), partial, root, version), [calls[0]]);
  assert.deepEqual(pendingChecks(calls, partial, root, version, [calls[1]]), calls);
  assert.deepEqual(pendingChecks(calls, { ...partial, discoveryDigest: undefined }, root, version), calls);
  assert.deepEqual(pendingChecks(calls, partial, root, version, [calls[1], calls[1]]), calls);
  const duplicate = { ...partial, checks: [...partial.checks!, partial.checks![1]] };
  assert.deepEqual(pendingChecks(calls, duplicate, root, version), calls);
});

test('环境、代码、来源或快照缺失时退回完整复验', () => {
  for (const current of [undefined,{...version, fingerprint:'d'.repeat(64)},{...version,environmentFingerprint:'f'.repeat(64)}]) {
    const checked = reconcileContinuationVersion(seed,current,undefined,indexProjectFacts([fact(2)]));
    assert.deepEqual(checked.verification?.checks?.map(c=>c.status),['not-run','not-run']);
  }
  for(const index of [undefined,indexProjectFacts([{...fact(2),source:{kind:'model',ref:'s',check:bindings[0]}}])]) {
    assert.deepEqual(reconcileContinuationVersion(seed,version,undefined,index).verification?.checks?.map(c=>c.status),['not-run','not-run']);
  }
});
