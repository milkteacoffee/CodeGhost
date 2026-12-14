import './ssr-css-loader';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreWorkspaceCodeVersion, verificationVersionStatus, type WorkspaceCodeVersion } from '../api/workspaceVersion';
import { createVerificationState } from '../api/verificationState';
import { reconcileContinuationVersion } from '../api/continuationVersion';
import { createContinuationTracker } from '../api/continuationState';
import { verificationDigest } from '../api/verificationIdentity';
import { appendUsage, parseUsageLedger, type UsageLedger } from '../api/usageLedger';
import { summarizeFailureUsage } from '../api/failureUsage';
import { createRequestCostTracker, restoreRequestCosts } from '../api/requestCosts';
import { buildUsageReport } from '../api/usageExport';
import { createTokenUsageTracker } from '../api/tokenUsage';
import { changeComposerDraft, parseComposerDrafts, type ComposerDraft } from '../api/composerDrafts';
Object.assign(globalThis, { React });
const { VerificationBadge } = await import('../components/VerificationBadge');
const { DraftRecoveryNotice } = await import('../components/DraftRecoveryNotice');
const { RequestCostLine } = await import('../components/RequestCostLine');
const version = (letter = 'a'): WorkspaceCodeVersion => ({ fingerprint: letter.repeat(64), files: 3, scope: 'non-ignored-workspace', capturedAt: 123 });
const pricing = { inputPerMillion: 2, outputPerMillion: 4 };
const now = Date.now();
const event = { providerId: 'fixture', model: 'fixture-model', probe: false, outcome: 'failure' as const,
  durationMs: 1, budgetPricing: pricing, usage: { inputTokens: 1000000, outputTokens: 0 } };
const blank = (): UsageLedger => ({ entries: [], expiredRequests: 0, omittedRequests: 0 });

test('续办绑定项目约定摘要，修改、停用或旧检查点缺摘要时仅撤销通过', () => {
  const before = verificationDigest('项目约定 v1 使用 JDK 17');
  const after = verificationDigest('项目约定 v2 使用 JDK 21');
  const checkpoint = createContinuationTracker('s', 'C:/fixture', undefined, false, '', 't', before).snapshot();
  assert.equal(checkpoint.projectFactDigest, before);
  assert.ok(!JSON.stringify(checkpoint).includes('JDK'));
  const seed = { ...checkpoint, verification: { status: 'passed' as const, codeVersion: version(),
    checks: [{ status: 'passed' as const }, { status: 'failed' as const }] } };
  assert.equal(reconcileContinuationVersion(seed, version(), before), seed);
  for (const [old, current] of [[before, after], [before, undefined], [undefined, after]]) {
    const changed = reconcileContinuationVersion({ ...seed, projectFactDigest: old }, version(), current);
    assert.equal(changed.verification?.status, 'not-run');
    assert.match(changed.verification!.diagnosticPreview![0], /项目约定/);
    assert.deepEqual(changed.verification?.checks?.map(check => check.status), ['not-run', 'failed']);
  }
  assert.equal(seed.verification.status, 'passed');
});

test('版本身份必须为完整宿主内容指纹；缺失数据保持未知', () => {
  assert.deepEqual(restoreWorkspaceCodeVersion(version()), version());
  for (const invalid of [{ ...version(), fingerprint: 'a1b2c3d' }, { ...version(), files: -1 }, { ...version(), scope: 'git-head' }]) assert.equal(restoreWorkspaceCodeVersion(invalid), undefined);
  assert.equal(verificationVersionStatus(version(), version()), 'valid');
  assert.equal(verificationVersionStatus(version(), version('b')), 'stale');
  assert.equal(verificationVersionStatus(version(), undefined), 'unknown');
});
test('后续检查针对不同内容版本时，旧检查不能保持通过', () => {
  const state = createVerificationState('C:/fixture');
  state.observe({ name: 'exec_command', arguments: { cmd: 'unit' } }, { status: 'passed', codeVersion: version() }, 0);
  const result = state.observe({ name: 'exec_command', arguments: { cmd: 'integration' } }, { status: 'passed', codeVersion: version('b') }, 0);
  assert.equal(result.verification.status, 'not-run');
  assert.equal(result.verification.checks?.find(check => check.cmd === 'unit')?.status, 'not-run');
});
test('续办代码变化或无法核对时失效旧通过，保留失败与原状态', () => {
  const seed = { version: 1 as const, sessionId: 's', taskId: 't', workspace: 'C:/fixture', edits: [], commands: [],
    verification: { status: 'passed' as const, codeVersion: version(), checks: [{ status: 'passed' as const }, { status: 'failed' as const }] } };
  for (const current of [undefined, version('b')]) {
    const next = reconcileContinuationVersion(seed, current);
    assert.equal(next.verification?.status, 'not-run');
    assert.deepEqual(next.verification?.checks?.map(check => check.status), ['not-run', 'failed']);
  }
  assert.equal(seed.verification.status, 'passed');
  assert.equal(reconcileContinuationVersion(seed, version()), seed);
});
test('失败请求带已知用量时并入总额与失败子集，不按免费处理', () => {
  const ledger = appendUsage(blank(), event, 'development', 's', pricing, now);
  assert.equal(ledger.entries[0].cost, 2);
  assert.equal(ledger.entries[0].inputTokens, 1000000);
  assert.equal(ledger.entries[0].failureRetryCost, 2);
  assert.equal(ledger.entries[0].failureRetryUnknownRequests, 0);
  assert.deepEqual(parseUsageLedger(JSON.stringify(ledger)), ledger);
  assert.equal(buildUsageReport(ledger, 7, now).rows[0].failureRetryCost, 2);
});
test('失败无用量保留待对账；成功的额外重试计入子集；同一回执不双计', () => {
  let ledger = appendUsage(blank(), { ...event, usage: undefined }, 'development', 's', pricing, now);
  assert.equal(ledger.entries[0].unpricedRequests, 1);
  assert.equal(ledger.entries[0].failureRetryUnknownRequests, 1);
  const retry = { ...event, outcome: 'success' as const, retryAttempt: 1, requestId: 'receipt-1', requestDay: ledger.entries[0].day };
  ledger = appendUsage(ledger, retry, 'development', 's', pricing, now);
  assert.equal(appendUsage(ledger, retry, 'development', 's', pricing, now), ledger);
  assert.deepEqual(summarizeFailureUsage(ledger, 7, now), { cost: 2, unknownRequests: 1, retryRequests: 1 });
});
test('旧失败记录保持未知金额；非法失败子集拒绝', () => {
  const ledger = appendUsage(blank(), event, 'development', 's', pricing, now);
  const row = { ...ledger.entries[0] }; delete row.failureRetryCost; delete row.failureRetryUnknownRequests; delete row.retryRequests;
  assert.equal(summarizeFailureUsage({ ...ledger, entries: [row] }, 7, now).unknownRequests, 1);
  assert.throws(() => parseUsageLedger(JSON.stringify({ ...ledger, entries: [{ ...row, failureRetryCost: 20 }] })));
});
test('每次真实请求回执计数，失败重试子集去重且不猜模型轮数', () => {
  const tracker = createRequestCostTracker();
  tracker.observe({ ...event, requestId: 'one' });
  tracker.observe({ ...event, requestId: 'one' });
  tracker.observe({ ...event, requestId: 'two', usage: undefined, retryAttempt: 1 });
  assert.deepEqual(tracker.snapshot(), { cost: 2, requests: 2, unknownRequests: 1, retryRequests: 1, failureRetryCost: 2, failureRetryUnknownRequests: 1 });
  const probe = createRequestCostTracker();
  probe.observe({ ...event, probe: true, requestId: 'task-probe' });
  assert.equal(probe.snapshot().cost, 2, '任务内真实探活也可能收费，不能从费用汇总消失');
});
test('中断前仅有部分用量时标为估算，没有回传时保持未知', () => {
  const tracker = createTokenUsageTracker('anthropic');
  assert.equal(tracker.snapshot(), undefined);
  tracker.read({ input_tokens: 50 });
  assert.deepEqual(tracker.snapshot(), { inputTokens: 50, outputTokens: 0, estimated: true });
  tracker.read({ output_tokens: 9 });
  assert.deepEqual(tracker.snapshot(), { inputTokens: 50, outputTokens: 9 });
});
test('重启恢复费用只保留白名单数值，拒绝负数与矛盾金额', () => {
  const value = { cost: 2, requests: 1, unknownRequests: 0, retryRequests: 0, failureRetryCost: 2, failureRetryUnknownRequests: 0 };
  assert.deepEqual(restoreRequestCosts({ ...value, prompt: 'must-not-survive' }), value);
  assert.equal(restoreRequestCosts({ ...value, failureRetryCost: 3 }), undefined);
  assert.equal(restoreRequestCosts({ ...value, unknownRequests: -1 }), undefined);
});
const draft: ComposerDraft = { key: 'work:s1', text: '保留未发送需求', savedAt: 123, revision: 'r1' };
test('草稿按会话隔离并拒绝覆盖并发更新', () => {
  const raw = changeComposerDraft(null, draft.key, draft);
  const second = { ...draft, key: 'work:s2', text: '另一个草稿', revision: 'r2' };
  const updated = changeComposerDraft(raw, second.key, second);
  assert.equal(parseComposerDrafts(updated).entries.length, 2);
  assert.throws(() => changeComposerDraft(updated, draft.key, { ...draft, revision: 'r3' }, 'stale'), /其他窗口/);
  assert.equal(parseComposerDrafts(changeComposerDraft(updated, draft.key, undefined, 'r1')).entries[0].text, second.text);
});
test('损坏或超量草稿拒绝读取，不静默丢弃或截断', () => {
  assert.throws(() => parseComposerDrafts('{broken'));
  assert.throws(() => changeComposerDraft(null, draft.key, { ...draft, text: 'x'.repeat(200001) }));
});
test('徽章、草稿和费用默认紧凑，未知不显示有效验证或免费', () => {
  const valid = renderToStaticMarkup(<VerificationBadge status="valid" version="a1b2c3d" />);
  assert.match(valid, /已验证/); assert.match(valid, /<code>a1b2c3d<\/code>/);
  assert.match(renderToStaticMarkup(<VerificationBadge status="stale" />), /验证已过期/);
  assert.doesNotMatch(renderToStaticMarkup(<VerificationBadge status="unknown" />), /已验证/);
  const draftHtml = renderToStaticMarkup(<DraftRecoveryNotice savedAt={123} restoreDisabled onRestore={() => {}} onDiscard={() => {}} />);
  assert.match(draftHtml, /发现历史草稿/); assert.match(draftHtml, /不会覆盖/);
  assert.match(renderToStaticMarkup(<RequestCostLine />), /消耗待对账/);
});
