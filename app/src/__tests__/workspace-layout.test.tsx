import './ssr-css-loader';
import * as React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { AIMessage, MessageList } from '../components/MessageList';
import { UserMessage } from '../components/UserMessage';
const { AccountStatusBar } = await import('../components/AccountStatusBar');
const { WorkspaceBranchControl } = await import('../components/WorkspaceBranchControl');
Object.assign(globalThis, { React });

test('用户消息保留定位、正文与时间，操作按钮位于气泡外侧', () => {
  const html = renderToStaticMarkup(<MessageList>
    <UserMessage index={7} editing={false} time="12:00" actions={<button type="button">复制</button>}><p>需求正文</p></UserMessage>
    <AIMessage live><p>回复正文</p></AIMessage>
  </MessageList>);
  assert.match(html, /data-chat-task-index="7" data-chat-message-index="7"/);
  assert.match(html, /aria-label="用户消息"/);
  assert.match(html, /<p>需求正文<\/p><\/div><div class="user-message-footer [^"]+"><button type="button">复制<\/button><time[^>]*>12:00<\/time>/);
  assert.match(html, /<article[^>]+data-live="true" aria-label="CodeGhost 本轮回复">.*<img[^>]+src="\/icon-codeghost\.svg".*<p>回复正文<\/p>/);
  assert.doesNotMatch(html, /message-role|>你<|is-editing/);
});

test('编辑与无附件状态不伪造时间、附件或动作，正文继续安全转义', () => {
  const html = renderToStaticMarkup(<UserMessage index={0} editing time="12:00" actions={<button>复制</button>}>
    {'<script>test</script>'}</UserMessage>);
  assert.match(html, /msg-user[^>]*is-editing/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<time|user-message-footer|message-attachments|<script>/);
});

test('账号区域在展开和紧凑态均有唯一登录和设置入口', () => {
  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(<AccountStatusBar compact={compact} />);
    assert.match(html, new RegExp(`data-compact="${compact}"`));
    assert.equal((html.match(/<button[^>]*aria-label="登录\/同步账号"/g) ?? []).length, 1);
    assert.equal((html.match(/<button[^>]*aria-label="打开设置"/g) ?? []).length, 1);
    assert.doesNotMatch(html, /role="menu"/);
  }
});

test('未选择项目时不伪造main分支；入口迁移保留Git授权与安全删除', () => {
  assert.equal(renderToStaticMarkup(<WorkspaceBranchControl workspacePath="" />), '');
  const branch = readFileSync(new URL('../components/WorkspaceBranchControl.tsx', import.meta.url), 'utf8');
  const sidebar = readFileSync(new URL('../components/Sidebar.tsx', import.meta.url), 'utf8');
  const top = readFileSync(new URL('../components/TopBar.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(sidebar, /branch-switcher|gitSwitchBranch/);
  assert.doesNotMatch(top, /openAccountLogin|account-menu-wrap/);
  assert.match(branch, /gitSwitchBranch\(repoPath, branch.name, branch.remote, repoPath\)/);
  assert.match(branch, /gitDeleteBranch\(repoPath, branch.name, repoPath\)/);
  assert.match(branch, /window.confirm/);
  assert.match(branch, /scope.current === context/);
});
