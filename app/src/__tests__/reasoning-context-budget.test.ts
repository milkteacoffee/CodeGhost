import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateMessageTokens, prepareContextWindow, sanitizeHistory, summarizeConversation } from '../api/agentContextWindow';
import { measureContextUsage } from '../api/contextUsage';
import { reasoningReplayTokens, type ReasoningReplay } from '../api/reasoningReplay';
import { ToolResultCache } from '../api/toolResultCache';
import type { ChatMessage } from '../api/chat';

const target = { providerId: 'synthetic', model: 'reasoning-model', protocol: 'responses' as const };
const replay: ReasoningReplay = { ...target, items: [{ type: 'reasoning', id: 'r1', summary: [],
  encrypted_content: 'synthetic-private-cipher-'.repeat(1800) }] };

test('回放不再零计量，界面与压缩估算都包含相同私有载荷', () => {
  const plain: ChatMessage = { role: 'assistant', content: '可见内容' };
  const withReplay = { ...plain, reasoningReplay: replay };
  const cost = reasoningReplayTokens(replay);
  assert.ok(cost > 10000);
  assert.equal(estimateMessageTokens(withReplay) - estimateMessageTokens(plain), cost);
  assert.equal(measureContextUsage([withReplay], [], target).categories.other
    - measureContextUsage([plain], [], target).categories.other, cost);
  assert.equal(measureContextUsage([withReplay], [], { ...target, model: 'other' }).categories.other, 4);
  for (const variant of [undefined, { ...target, protocol: 'openai' as const, content: 'x'.repeat(4000) },
    { ...target, protocol: 'anthropic' as const, blocks: [{ type: 'thinking' as const, thinking: 'x', signature: 'sig' }] }]) {
    assert.ok(reasoningReplayTokens(variant) >= 0);
  }
});

test('空文本工具交换与原生回放保留，机械摘要不会复制密文', () => {
  const exchange: ChatMessage = { role: 'assistant', content: '', reasoningReplay: replay,
    toolExchange: [{ call: { id: 'c1', name: 'read_file', arguments: { path: 'fixture.ts' } }, content: '完整工具结果' }] };
  assert.deepEqual(sanitizeHistory([{ role: 'system', content: '不可信' }, { role: 'user', content: '' }, exchange]),
    [exchange]);
  assert.equal(sanitizeHistory([{ role: 'assistant', content: '', reasoningReplay: replay }]).length, 1);
  const summary = summarizeConversation([exchange], 1024);
  assert.match(String(summary.content), /完整工具结果/);
  assert.doesNotMatch(String(summary.content), /synthetic-private-cipher|encrypted_content|signature/);
});

test('显式输出预留与缓存窗口一致，当前工具交换不会被裁成半对', () => {
  const messages: ChatMessage[] = [{ role: 'system', content: '固定系统规则' }];
  for (let index = 0; index < 18; index += 1) {
    messages.push({ role: index % 2 ? 'assistant' : 'user', content: String(index).repeat(500),
      ...(index === 1 ? { reasoningReplay: replay } : {}) });
  }
  const prompt: ChatMessage = { role: 'user', content: '当前项目任务' };
  const exchange: ChatMessage = { role: 'assistant', content: '', reasoningReplay: replay,
    toolExchange: [{ call: { id: 'c1', name: 'read_file', arguments: {} }, content: '最近读取结果' }] };
  messages.push(prompt, exchange);
  const pinned = new Set([prompt]);
  const expected = prepareContextWindow(messages, 20000, pinned, { responseTokenReserve: 8000 });
  const cache = new ToolResultCache('D:/synthetic-no-io');
  try {
    assert.deepEqual(cache.prepareWindow(messages, 20000, pinned, 8000), expected);
    assert.ok(expected.messages.includes(exchange));
    assert.ok(expected.messages.includes(prompt));
    assert.strictEqual(expected.messages.at(-1)?.toolExchange, exchange.toolExchange);
    assert.ok(expected.compaction);
    assert.doesNotMatch(String(expected.summary?.content ?? ''), /synthetic-private-cipher/);
    const callback = prepareContextWindow(messages, 20000, pinned, () => 20);
    assert.equal(callback.compaction, undefined);
    const ordinary = prepareContextWindow(messages, 20000, pinned);
    assert.ok((expected.compaction?.droppedMessages ?? 0) >= (ordinary.compaction?.droppedMessages ?? 0));
  } finally {
    cache.dispose();
  }
});
