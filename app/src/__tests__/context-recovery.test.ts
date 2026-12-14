import assert from 'node:assert/strict';
import test from 'node:test';
import { contextUsageTotal, measureContextUsage, restoredContextUsage, validContextUsage, withReportedContextUsage } from '../api/contextUsage';
import { serializeSessionStorage } from '../api/sessionPersistence';
import { prepareSessionTurn, sessionHistory } from '../api/sessionTurn';
import { prepareSessionCompaction } from '../api/sessionCompaction';
import type { Session } from '../data/types';

const original: Session = { id: 'restored', title: '合成恢复会话', model: 'fixture', time: '', status: 'done',
  badge: ['done', '完成'], meta: '', chips: [], files: [], messages: [
    { t: 'user', text: '用户确认项目颜色为蓝色，文件为 src/theme.css' }, { t: 'agent', text: '已记录约束，尚未修改文件。' },
  ] };
const roundTrip = (session: Session): Session => JSON.parse(serializeSessionStorage({ work: [session] })).work[0];

await test('旧会话重启后从自己的保存历史恢复估算，不显示空上下文', () => {
  const saved = roundTrip(original);
  const usage = restoredContextUsage(saved.contextUsage, saved)!;
  assert.ok(validContextUsage(usage)); assert.equal(usage.source, 'saved-history');
  assert.ok(contextUsageTotal(usage) > 0); assert.ok(usage.categories.messages > 0);
  assert.equal(usage.reportedTotal, undefined); assert.equal(usage.categories.systemPrompt, 0);
  assert.equal(saved.contextUsage, undefined); assert.deepEqual(saved.messages, original.messages);
});
await test('有效请求统计经持久化保持原数值，零供应商统计不能遮蔽真实历史', () => {
  const measured = measureContextUsage(sessionHistory(original.messages), []);
  const saved = roundTrip({ ...original, contextUsage: withReportedContextUsage(measured, 4321) });
  assert.equal(restoredContextUsage(saved.contextUsage, saved), saved.contextUsage);
  assert.equal(contextUsageTotal(saved.contextUsage!), 4321);
  const zero = withReportedContextUsage(measured, 0);
  assert.equal(contextUsageTotal(zero), measured.estimatedTotal);
  assert.ok(contextUsageTotal(restoredContextUsage(measureContextUsage([], []), saved)!) > 0);
});
await test('空会话不伪造用量，损坏快照按本会话重建，不跨会话借数', () => {
  assert.equal(restoredContextUsage(undefined, { messages: [] }), undefined);
  const corrupt = { ...measureContextUsage([], []), estimatedTotal: -1 };
  const restored = restoredContextUsage(corrupt, original)!;
  assert.ok(validContextUsage(restored)); assert.equal(restored.source, 'saved-history');
  const separate = restoredContextUsage(undefined, { messages: [{ t: 'user', text: 'abcd' }] })!;
  assert.equal(separate.categories.messages, 1);
  assert.notEqual(separate.estimatedTotal, restored.estimatedTotal);
});
await test('重启后的下一次文本请求仍携带真实历史与保存摘要', async () => {
  const saved = roundTrip({ ...original, turnCount: 5, memory: {
    text: '合成累积约束：只能修改获准文件；未完成验证。', turnAt: 3, updatedAt: '2026-11-04T07:00:00Z', foldedMessages: 4,
  } });
  const result = await prepareSessionTurn({ text: '继续处理，不改变颜色约束' }, { session: saved, providerId: 'fixture', model: 'fixture' }, { persist() {} });
  assert.deepEqual(result.history, sessionHistory(original.messages));
  assert.match(String(result.memoryMessage?.content), /只能修改获准文件/);
  assert.match(String(result.history[0].content), /src\/theme\.css/);
  assert.equal(result.turnCount, 6);
});
await test('自动折叠后重启恢复累计记忆与近期消息，不因统计缺失清空记忆', async () => {
  const messages = Array.from({ length: 60 }, (_, index) => ({ id: `history-${index}`,
    t: index % 2 ? 'agent' as const : 'user' as const, text: `合成历史 ${index}：保留决定与未完成验证 ` + 'fixture '.repeat(75) }));
  const history = sessionHistory(messages);
  const folded = prepareSessionCompaction({ messages, turnCount: 200,
    historyTokens: measureContextUsage(history, []).estimatedTotal + 10, inputBudget: 5_000, pendingTokens: 10 });
  assert.equal(folded.status, 'folded');
  const saved = roundTrip({ ...original, messages: folded.messages, memory: folded.memory, turnCount: 200 });
  const usage = restoredContextUsage(undefined, saved)!;
  assert.deepEqual(saved.messages, messages, '重启后仍能查看全部原文');
  assert.ok(usage.estimatedTotal > measureContextUsage(sessionHistory(saved.messages, saved.memory), []).estimatedTotal);
  assert.ok(usage.estimatedTotal < measureContextUsage(history, []).estimatedTotal);
  const result = await prepareSessionTurn({ text: '重试当前任务', retry: true }, { session: saved, providerId: 'fixture', model: 'fixture' }, { persist() {} });
  assert.deepEqual(result.history, [], '旧版部分整理升级后，通过交接记忆开启新窗口');
  assert.equal(result.folded?.reason, 'window-reset');
  assert.equal(result.memory?.windowReset, true);
  assert.ok(result.history.length < history.length);
  assert.ok(result.memoryMessage); assert.match(result.memory!.text, /合成历史/);
  assert.equal(result.turnCount, 200);
});
