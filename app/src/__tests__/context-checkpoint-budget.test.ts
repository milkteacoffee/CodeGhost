import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateMessageTokens, estimateConversationTokens, prepareContextWindow } from '../api/agentContextWindow';
import { getDefaultSystemPrompt } from '../api/agentPrompts';
import type { ChatMessage } from '../api/chat';

test('固定约束接近输入上限时最小摘要不得挤爆窗口，原文仍有归档来源', () => {
  const system: ChatMessage = { role: 'system', content: 'x'.repeat(4000) };
  const fact: ChatMessage = { role: 'user', content: 'pinned fact' };
  const old: ChatMessage = { role: 'assistant', content: 'old history '.repeat(500) };
  const current: ChatMessage = { role: 'user', content: 'current task' };
  const fixed = [system, fact, current].reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  const limit = fixed + 220;
  const window = prepareContextWindow([system, fact, old, current], limit, new Set([fact, current]), { reset: true, responseTokenReserve: 200 });
  assert(estimateConversationTokens(window.messages) <= limit - 200);
  for (const message of [system, fact, current]) assert(window.messages.includes(message));
  assert(window.dropped?.includes(old));
});

test('受限任务只注入可用工具说明，安全边界不裁剪，空名单沿用现有全工具语义', () => {
  const full = getDefaultSystemPrompt(); const restricted = getDefaultSystemPrompt(['read_file']);
  assert(full.includes('- exec_command(')); assert(!restricted.includes('- exec_command('));
  assert(restricted.includes('- read_file(')); assert(restricted.includes('安全边界：'));
  assert.equal(getDefaultSystemPrompt([]), full); assert(restricted.length < full.length);
});
