import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { newUserSkill, newMcpServer, saveAgentSettings, getAgentSettings } from '../api/agentSettings';
const { UserMessage } = await import('../components/UserMessage');
const { WorkspaceNavigation } = await import('../components/WorkspaceNavigation');
const { AgentSkillsWorkspace } = await import('../components/AgentSkillsWorkspace');
const { ProviderMark } = await import('../components/ProviderMark');
const { PROVIDERS } = await import('../data/providers');
const { reducer, initialState } = await import('../store/store');
const { sessionTurnFixture } = await import('./sessionTurnFixture');
const { createSessionSerializer } = await import('../api/sessionPersistence');

test('消息角色与时间可辨认，操作仍在正文外；工作导航不重复设置技能入口', () => {
  const message = renderToStaticMarkup(<UserMessage index={1} editing={false} time="14:00" actions={<button>复制</button>}>测试需求</UserMessage>);
  assert.match(message, /aria-label="用户消息"/);
  assert.match(message, /user-message-footer.*<time[^>]*>14:00<\/time>/);
  const nav = renderToStaticMarkup(<WorkspaceNavigation value="sessions" onChange={() => {}} />);
  assert.match(nav, /自动化/); assert.doesNotMatch(nav, /Agent 技能|skills-navigation-entry/);
});

test('独立技能管理展示真实配置与内置说明，首屏不连接或执行工具', () => {
  const storage = new Map<string, string>();
  Object.assign(globalThis, { window: new EventTarget(), localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) } });
  saveAgentSettings({ ...getAgentSettings(), userSkills: [{ ...newUserSkill(), name: '合成技能' }], mcpServers: [{ ...newMcpServer(), name: '合成服务', enabled: false }] });
  const html = renderToStaticMarkup(<AgentSkillsWorkspace onClose={() => { throw Error('SSR不能执行'); }} />);
  for (const text of ['技能与连接器', '返回工作区', '合成技能', '合成服务', '内置 Skill', '已停用', '能力详情', '选择一项能力']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('Authorization:'));
});

test('统一圆角与高度令牌，保存栏参与正常布局，气泡样式由消息组件控制', () => {
  const css = readFileSync(new URL('../globals.css', import.meta.url), 'utf8');
  for (const token of ['--radius-sm', '--radius-md', '--radius-lg', '--radius-xl', '--shadow-elevation-1', '--shadow-elevation-2', '--shadow-elevation-3']) assert.ok(css.includes(token));
  assert.doesNotMatch(css, /\.msg-user \.bubble/);
  const modelCss = readFileSync(new URL('../components/model-settings.css', import.meta.url), 'utf8');
  assert.match(modelCss, /\.mm-actions \{ position: static/);
  assert.ok(!/\.mm-actions[^}]+position: sticky/.test(modelCss));
});

test('供应商标识全部本地呈现，中转站使用名称头像，不发起favicon请求', () => {
  for (const provider of PROVIDERS) {
    const html = renderToStaticMarkup(<ProviderMark provider={provider} />);
    assert.ok(html.length > 20); assert.ok(!/<img[^>]+src="https?:/.test(html));
    if (provider.id === 'oneapi') { assert.match(html, /provider-avatar/); assert.match(html, />O<\/span>/); }
  }
});

test('历史恢复同步界面，保留读取期间的新改动；同会话竞态拒绝覆盖', () => {
  const a = { ...sessionTurnFixture(), id: 'a', title: 'base-a' }, b = { ...sessionTurnFixture(), id: 'b', title: 'base-b' };
  const serialize = createSessionSerializer();
  const previous = serialize({ work: [a, b] });
  const changed = JSON.parse(previous); changed.work[1].title = 'remote-b';
  const payload = { previous, merged: JSON.stringify(changed), rejected: false };
  const state = { ...initialState, sessionId: 'a', sessions: { work: [{ ...a, title: 'new-local-a' }, b] } };
  const result = reducer(state, { type: 'REBASE_SAVED_HISTORY', payload });
  assert.equal(result.sessions.work[0].title, 'new-local-a'); assert.equal(result.sessions.work[1].title, 'remote-b');
  assert.equal(result.sessionId, 'a'); assert.equal(payload.rejected, false);
  const race = { ...state, sessions: { work: [a, { ...b, title: 'raced-b' }] } };
  assert.equal(reducer(race, { type: 'REBASE_SAVED_HISTORY', payload }), race);
  assert.equal(payload.rejected, true);
});
