import React from 'react';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import './ssr-css-loader';
import type { Session } from '../data/types';
import { messageReference, continuationReference, referenceIndex, quoteSummary } from '../api/messageQuote';
const { MessageQuote } = await import('../components/MessageQuote');
const { ToolFormatRecoveryNotice } = await import('../components/ToolFormatRecoveryNotice');
const session = { id: 's', messages: [{ id: 'u', t: 'user', text: '请继续' }, { id: 'a', t: 'text', runId: 'r', text: '# 结果\n\n**完成**修改' }] } as Session;

test('引用身份匹配会话、消息和轮次，旧数据和分页占位不猜测来源', () => {
  const reference = messageReference(session, 1)!;
  assert.equal(reference.role, 'assistant'); assert.equal(referenceIndex(session, reference), 1);
  assert.equal(referenceIndex(session, { ...reference, sessionId: 'other' }), -1);
  assert.equal(referenceIndex(session, { ...reference, runId: 'other' }), -1);
  assert.equal(messageReference(session, 0)?.role, 'user'); assert.equal(messageReference(session, 99), undefined);
  assert.equal(messageReference({ ...session, messages: [{ t: 'text', text: 'legacy' }] }, 0), undefined);
  assert.equal(messageReference({ ...session, messages: [{ ...session.messages[1], historyRef: {} as any }] }, 0), undefined);
  const continuation = continuationReference(session, 1)!;
  assert.equal(continuation.context, 'history'); assert.equal(continuation.text, '结果 完成修改');
  assert.equal(continuationReference(session, -1), undefined);
  assert.equal(quoteSummary('x'.repeat(300)).length, 180);
});
test('引用可点击、摘要转义并显示角色；不可定位时仍保留摘要', () => {
  const reference = messageReference(session, 0)!;
  assert.match(renderToStaticMarkup(<MessageQuote reference={reference} onLocate={() => {}} />), /<small>你<\/small>/);
  assert.doesNotMatch(renderToStaticMarkup(<MessageQuote reference={reference} onLocate={() => {}} />), /disabled/);
  assert.match(renderToStaticMarkup(<MessageQuote reference={{ ...reference, role: undefined, text: '' }} />), /disabled="".*?<small>CodeGhost<\/small><span>查看原消息/s);
  assert.equal(renderToStaticMarkup(<ToolFormatRecoveryNotice />), '');
  assert.equal(renderToStaticMarkup(<ToolFormatRecoveryNotice event={{ phase: 'finished', attempt: 1, maxAttempts: 3 }} />), '');
  assert.match(renderToStaticMarkup(<ToolFormatRecoveryNotice event={{ phase: 'correcting', attempt: 2, maxAttempts: 3 }} />), /2\/3/);
});
