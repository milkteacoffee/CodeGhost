import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageActions } from '../components/MessageActions';
import { getFeedbackState, resetFeedback } from '../api/feedback';

const { FeedbackSettings } = await import('../components/FeedbackSettings');
Object.assign(globalThis, { React });

const noop = () => {};
const message = { t: 'user' as const, id: 'synthetic-user', text: '继续开发下一个版本' };

test('消息的五项操作与只读边界保持可访问', () => {
  const render = (readOnly: boolean) => renderToStaticMarkup(<MessageActions message={message}
    readOnly={readOnly} onCopy={noop} onQuote={noop} onEdit={noop} onRetry={noop} onFork={noop} />);
  const editable = render(false), archived = render(true);
  for (const label of ['复制正文', '引用消息', '编辑并重发', '重试此消息', '从这里分叉']) {
    assert.ok(editable.includes(`aria-label="${label}"`));
  }
  assert.equal((archived.match(/disabled=""/g) ?? []).length, 4);
  assert.equal((editable.match(/disabled=""/g) ?? []).length, 0);
  assert.equal((editable.match(/<svg[^>]*width="14"/g) ?? []).length, 5);
});

test('空消息、流式消息和缺少身份的消息不出现操作栏', () => {
  for (const patch of [{ id: undefined }, { text: '' }, { live: true }]) {
    assert.equal(renderToStaticMarkup(<MessageActions message={{ ...message, ...patch }}
      readOnly={false} onCopy={noop} onQuote={noop} />), '');
  }
});

test('反馈仍采用真实未勾选复选框，保留字段验证和附件入口', () => {
  resetFeedback();
  const markup = renderToStaticMarkup(<FeedbackSettings appVersion="fixture" />);
  assert.match(markup, /type="checkbox"/);
  assert.doesNotMatch(markup, /checked=""/);
  assert.equal(getFeedbackState().draft.consent, false);
  assert.match(markup, /class="feedback-consent-check" aria-hidden="true"/);
  assert.match(markup, /minLength="2"/i);
  assert.match(markup, /minLength="10"/i);
  assert.match(markup, /feedback-attach/);
  assert.match(markup, /不自动上传日志、项目代码或模型配置/);
  assert.match(markup, /type="submit"[^>]*disabled=""/);
});
