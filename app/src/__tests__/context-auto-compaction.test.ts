import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Session } from '../data/types';
import { measureContextUsage, validContextUsage, withReportedContextUsage } from '../api/contextUsage';
import { calibratedContextInputBudget, calibratedContextRejection, contextTarget, rememberContextCalibration } from '../api/contextCalibration';
import { isContextWindowRejection, rejectedContextInputBudget, rejectedSessionContext, validContextRejection,
  withRejectedContextUsage, rememberRejectedContextError, rejectedContextForError } from '../api/contextRejection';
import { prepareSessionTurn } from '../api/sessionTurn';
import { sessionHistory } from '../api/sessionHistory';
import { saveProviderOverride } from '../api/providerConfig';
import { measureRequestContext } from '../api/contextRequestBudget';

const storage = new Map<string, string>();
Object.assign(globalThis, { window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });
saveProviderOverride('oneapi', { protocol: 'openai', baseUrl: 'https://auto-context.invalid/v1',
  modelCapabilities: { 'gpt-6.1-sol': { reasoning: 'openai-xhigh-required' } } });
const target = contextTarget('oneapi', 'gpt-6.1-sol');
const observedAt = Date.parse('2026-11-23T03:29:21Z');
let sequence = 0;
function legacySession(): Session {
  const messages: Message[] = Array.from({ length: 106 }, (_, index) => [
    { t: 'user' as const, id: 'user-' + index, text: '合成用户任务' },
    { t: 'activity' as const },
    ...(index < 23 ? [{ t: 'text' as const, text: '合成回复', contextMessages: [{ role: 'assistant' as const,
      content: '', toolExchange: [{ call: { id: 'read-' + index, name: 'read_file', arguments: { path: 'fixture.ts' } },
        content: 'x'.repeat(139000), isError: false }] }] }]
      : [{ t: 'error' as const, text: 'HTTP 400: Your input exceeds the context window of this model.' }]),
  ]).flat();
  const usage = { ...measureContextUsage(sessionHistory(messages), [], target), observedAt, calibration: 1 };
  assert.ok(usage.estimatedTotal > 790000 && usage.estimatedTotal + 65536 < 1000000);
  return { id: 'auto-context-' + ++sequence, title: '合成旧会话', model: target.model, time: '', status: 'err',
    badge: ['err', '失败'], chips: [], files: [], meta: '', messages, turnCount: 106, contextUsage: usage };
}

test('106轮旧会话估算仍低于1M时，明确上游超限也触发本地压缩，重试不再跳过', async () => {
  for (const retry of [true, false]) {
    const session = legacySession();
    const before = JSON.stringify(session);
    const patches: Partial<Session>[] = [];
    const notices: string[] = [];
    const result = await prepareSessionTurn({ text: '继续合成任务', retry },
      { session, providerId: target.providerId, model: target.model, maxContextTokens: 1000000, reasoningLevel: '超高' },
      { persist: patch => { patches.push(patch); }, notify: text => { notices.push(text); },
        compact: async () => assert.fail('上游拒绝恢复先做本地整理，不追加摘要模型请求') });
    assert.equal(JSON.stringify(session), before);
    assert.equal(result.messages, session.messages);
    assert.equal(result.turnCount, retry ? 106 : 107);
    assert.equal(result.folded?.reason, 'provider-rejection');
    assert.equal(result.folded?.degraded, true);
    assert.ok((result.memory?.coveredMessages ?? 0) > 0);
    assert.ok(result.history.length < sessionHistory(session.messages).length);
    assert.ok(patches.some(patch => patch.contextUsage?.rejection));
    assert.ok(patches.some(patch => patch.memory?.coveredMessages));
    assert.ok(notices.some(text => text.includes('上游已判定') && text.includes('未追加摘要模型请求')));
  }
});

test('没有明确上下文拒绝时仍按预算触发，不以轮数或任意400触发压缩', async () => {
  const session = legacySession();
  session.messages.at(-1)!.text = 'HTTP 400: unsupported parameter';
  // 此分支验证低于70%预算时不因普通400或轮数整理；上面的800k样本已超过自动阈值。
  for (const message of session.messages) for (const context of message.contextMessages ?? []) {
    for (const exchange of context.toolExchange ?? []) exchange.content = exchange.content.slice(0, 40000);
  }
  const inputBudget = 1000000 - 65536;
  assert.ok(measureContextUsage(sessionHistory(session.messages), [], target).estimatedTotal < inputBudget * 0.7);
  const result = await prepareSessionTurn({ text: '继续' },
    { session, providerId: target.providerId, model: target.model, maxContextTokens: 1000000, reasoningLevel: '超高' },
    { persist: () => undefined, compact: async () => assert.fail('没有触及预算') });
  assert.equal(result.memory, undefined);
  assert.equal(result.folded, undefined);
});

test('拒绝状态、恢复目标与成功校准分别保留，失败不伪造供应商真实Token', () => {
  const session = legacySession();
  const rejected = withRejectedContextUsage(session.contextUsage!, 65536, 1000000);
  assert.equal(rejected.reportedTotal, undefined);
  assert.equal(rejected.calibration, 1);
  assert.ok(validContextUsage(rejected));
  rememberContextCalibration(session.id, JSON.parse(JSON.stringify(rejected)));
  assert.equal(calibratedContextRejection(session.id, target)?.estimatedInputTokens, rejected.estimatedTotal);
  const budget = rejectedContextInputBudget(rejected.rejection!);
  assert.equal(calibratedContextInputBudget(session.id, target), budget);
  assert.equal(measureRequestContext([], [], target, session.id).recoveryInputBudget, budget);
  const confirmed = withReportedContextUsage(rejected, 100);
  assert.equal(confirmed.rejection, undefined);
  assert.equal(confirmed.recoveryInputBudget, budget);
  rememberContextCalibration(session.id, confirmed);
  assert.equal(calibratedContextRejection(session.id, target), undefined);
  assert.equal(calibratedContextInputBudget(session.id, target), budget);
  assert.equal(calibratedContextInputBudget('another-session', target), undefined);
  assert.equal(calibratedContextInputBudget(undefined, target), undefined);
  assert.equal(calibratedContextRejection(undefined, target), undefined);
});

test('仅匹配连接、模型和协议，已经成功或后来已有效整理的会话不强制重复压缩', () => {
  const session = legacySession();
  assert.ok(rejectedSessionContext(session, target));
  for (const different of [{ ...target, model: 'other' }, { ...target, providerId: 'other' },
    { ...target, protocol: 'responses' as const }, { ...target, endpoint: 'https://other.invalid' }]) {
    assert.equal(rejectedSessionContext(session, different), undefined);
  }
  assert.equal(rejectedSessionContext({ ...session, contextUsage: undefined }, target), undefined);
  assert.equal(rejectedSessionContext({ ...session, contextUsage: { ...session.contextUsage!, target: undefined } }, target), undefined);
  assert.equal(rejectedSessionContext({ ...session, messages: [...session.messages, { t: 'text', text: '已成功' }] }, target), undefined);
  assert.equal(rejectedSessionContext({ ...session, contextUsage: { ...session.contextUsage!, observedAt: undefined } }, target), undefined);
  assert.equal(rejectedSessionContext({ ...session, memory: { text: '新摘要', turnAt: 106, updatedAt: new Date(observedAt + 1000).toISOString(),
    coveredMessages: 1, throughMessageId: session.messages[0].id } }, target), undefined);
  assert.ok(rejectedSessionContext({ ...session, memory: { text: '失配摘要', turnAt: 106, updatedAt: new Date(observedAt + 1000).toISOString(),
    coveredMessages: 1, throughMessageId: 'missing' } }, target));
  const marked = withRejectedContextUsage(session.contextUsage!, 65536);
  assert.equal(rejectedSessionContext({ ...session, contextUsage: marked }, target), marked);
});

test('当前任务过大或无法整理时本地终止，不因上游拒绝继续发送同一输入', async () => {
  const session = legacySession();
  await assert.rejects(prepareSessionTurn({ text: 'x'.repeat(4000000), retry: true },
    { session, providerId: target.providerId, model: target.model, maxContextTokens: 1000000 },
    { persist: () => undefined, compact: async () => assert.fail('不得追加请求') }), /CONTEXT_RECOVERY_BLOCKED/);
});

test('非法拒绝标记、非上下文错误和非Error值不能伪造恢复凭据', () => {
  assert.equal(isContextWindowRejection(new Error('API_400: Your input exceeds the context window of this model')), true);
  assert.equal(isContextWindowRejection('HTTP 413 context length exceeded'), true);
  for (const error of [undefined, {}, new Error('API_401'), new Error('API_400: unsupported parameter')]) assert.equal(isContextWindowRejection(error), false);
  for (const marker of [undefined, null, { observedAt: -1 }, { observedAt: 1, estimatedInputTokens: 0 },
    { observedAt: 1, estimatedInputTokens: 10, maxOutputTokens: 0 },
    { observedAt: 1, estimatedInputTokens: 10, maxContextTokens: 0 }]) assert.equal(validContextRejection(marker as never), false);
  const usage = withRejectedContextUsage(measureContextUsage([{ role: 'user', content: 'data' }], [], target), 1);
  const error = new Error('API_400: maximum context length');
  rememberRejectedContextError(error, usage);
  assert.equal(rejectedContextForError(error), usage);
  rememberRejectedContextError('invalid', usage);
  assert.equal(rejectedContextForError('invalid'), undefined);
  assert.equal(validContextUsage({ ...usage, recoveryInputBudget: 0 }), false);
  assert.equal(validContextUsage({ ...usage, rejection: { ...usage.rejection!, observedAt: NaN } }), false);
});
