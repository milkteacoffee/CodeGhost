import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message } from '../data/types';
import { sessionTurnFixture } from './sessionTurnFixture';
import { matchesViewedMessage, turnHistoryReference } from '../lib/historyMessageActions';
import { conversationBlocks } from '../lib/conversationBlocks';

const reference = (position: number) => ({ sessionId: 'view-actions', page: 'a'.repeat(64), digest: 'b'.repeat(64), index: position % 64, position });

test('已验证展示原文可复制和引用，原会话仍保留historyRef且陈旧来源不能操作', () => {
  const message: Message = { t: 'text', id: 'saved-message', text: '完整原文\n尾部空格 ' };
  const stored: Message = { t: 'text', id: message.id, historyRef: reference(0) };
  const expected = { ...sessionTurnFixture(), id: 'view-actions', workspacePath: 'D:/fixture/history-actions', messages: [stored] };
  const messages = [message];
  assert.equal(matchesViewedMessage(expected, expected, messages, message, 0), true);
  assert.ok(expected.messages[0].historyRef); assert.equal(expected.messages[0].text, undefined);
  for (const current of [undefined, { ...expected, id: 'another' }, { ...expected, workspacePath: 'D:/outside' },
    { ...expected, messages: [{ ...stored, historyRef: { ...reference(0), digest: 'c'.repeat(64) } }] },
    { ...expected, messages: [] }]) {
    assert.equal(matchesViewedMessage(current, expected, messages, message, 0), false);
  }
  assert.equal(matchesViewedMessage(expected, expected, [structuredClone(message)], message, 0), false);
  assert.equal(matchesViewedMessage(expected, expected, messages, message, -1), false);
});

test('普通可见正文仍核对当前消息类型、id、run与原文，不授权修改历史', () => {
  const message: Message = { t: 'text', id: 'inline', runId: 'run-one', text: '当前正文' };
  const expected = { ...sessionTurnFixture(), messages: [message] };
  assert.equal(matchesViewedMessage(expected, expected, [message], message, 0), true);
  for (const patch of [{ text: '已编辑' }, { runId: 'run-two' }, { t: 'user' as const }, { historyRef: reference(0) }]) {
    assert.equal(matchesViewedMessage({ ...expected, messages: [{ ...message, ...patch }] }, expected, [message], message, 0), false);
  }
});

test('向前游标耗尽后同turn仍有逐出页面重读入口，不另造回复或改变原始位置', () => {
  const messages: Message[] = [{ t: 'user', id: 'goal', text: '原需求' },
    ...Array.from({ length: 254 }, (_, index) => ({ t: 'tools' as const, id: `tool-${index}`, text: '保留过程' })),
    { t: 'text', id: 'result', text: '最终结论' }];
  for (let index = 128; index < 255; index++) messages[index] = { t: 'tools', id: `tool-${index}`, historyRef: reference(index) };
  const blocks = conversationBlocks(messages);
  const assistant = blocks.find(block => block.kind === 'assistant')!;
  assert.equal(blocks.filter(block => block.kind === 'assistant').length, 1);
  assert.equal(blocks.filter(block => block.kind === 'history').length, 0);
  assert.equal(turnHistoryReference(assistant)?.position, 254);
  const forward = { reference: reference(127), turnStart: 0, turnEnd: messages.length, remainingMessages: 127, sameTurn: true };
  assert.equal(turnHistoryReference(assistant, forward)?.position, 127, '优先仍有效的向前游标');
  assert.equal(turnHistoryReference(assistant, { ...forward, turnStart: 300, turnEnd: 400 })?.position, 254, '其他轮的游标不替代本轮入口');
  assert.equal(assistant.items.at(-1)?.index, 255);
});
