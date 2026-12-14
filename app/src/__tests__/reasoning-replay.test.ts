import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AnthropicThinkingReplay } from '../api/reasoningReplay';
import { anthropicMessageHistory, openAIMessageHistory, type ChatMessage } from '../api/chat';

test('签名与加密思考块按原索引回传，仅限原供应商模型协议', () => {
  const replay = new AnthropicThinkingReplay();
  replay.observe({ type: 'content_block_start', index: 2, content_block: { type: 'redacted_thinking', data: 'opaque' } });
  replay.observe({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '先' } });
  replay.observe({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '检查' } });
  replay.observe({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed' } });
  const blocks = replay.snapshot();
  assert.deepEqual(blocks, [{ type: 'thinking', thinking: '先检查', signature: 'signed' }, { type: 'redacted_thinking', data: 'opaque' }]);
  const target = { providerId: 'oneapi', model: 'fixture' };
  const message: ChatMessage = { role: 'assistant', content: 'OK', reasoningReplay: { ...target, protocol: 'anthropic', blocks } };
  assert.deepEqual((anthropicMessageHistory([message], target)[0].content as unknown[])[0], blocks[0]);
  assert.equal(anthropicMessageHistory([message], { ...target, providerId: 'other' })[0].content, 'OK');
  assert.equal(anthropicMessageHistory([message], { ...target, model: 'other' })[0].content, 'OK');
  assert.equal(openAIMessageHistory([message], target)[0].reasoning_content, undefined);
  message.reasoningReplay = { ...target, protocol: 'openai', content: 'reasoning' };
  assert.equal(openAIMessageHistory([message], target)[0].reasoning_content, 'reasoning');
  assert.equal(openAIMessageHistory([message], { ...target, model: 'other' })[0].reasoning_content, undefined);
});
