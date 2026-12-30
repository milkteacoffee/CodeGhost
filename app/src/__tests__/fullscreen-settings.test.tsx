import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { getAgentSettings, newMcpServer, newUserSkill } from '../api/agentSettings';
import { filterSkillCatalog, skillCatalogEntries, skillCatalogTogglePatch, skillCatalogVisual } from '../api/skillCatalogPresentation';
const { filterSettingsNavigation, settingsNavigationTab } = await import('../components/SettingsNavigation');
const { SettingsWorkspaceFrame } = await import('../components/SettingsWorkspaceFrame');
const { SkillCatalogCard } = await import('../components/SkillCatalogCard');

const settings = { ...getAgentSettings(), skillsEnabled: true,
  userSkills: [{ ...newUserSkill(), name: 'Document guide', description: '说明文档', enabled: true }],
  mcpServers: [{ ...newMcpServer(), name: 'Local tools', enabled: true }] };
const project = [{ name: 'project-rule', description: '项目约定' }];

test('全屏设置共用导航，保留返回与详情内容，不创建遮罩或嵌套弹窗', () => {
  const html = renderToStaticMarkup(<SettingsWorkspaceFrame selected="skills" onSelect={() => {}} onBack={() => {}}><div>内容</div></SettingsWorkspaceFrame>);
  assert.match(html, /settings-workspace modal-settings/); assert.match(html, /返回工作区/);
  assert.match(html, /搜索设置/); assert.match(html, /技能与连接器/); assert.match(html, /id="settings-tab-appearance"/);
  assert.equal((html.match(/role="dialog"/g) ?? []).length, 1); assert.doesNotMatch(html, /modal-mask|modal modal-settings/);
  const tabs = html.match(/<button[^>]*role="tab"[^>]*>.*?<\/button>/g) ?? [];
  assert.equal(tabs.length, filterSettingsNavigation('').flatMap(group => group.ids).length);
  const glyphs = tabs.map(tab => {
    const icons = [...tab.matchAll(/class="settings-nav-icon" aria-hidden="true"><svg[^>]*class="lucide (lucide-[\w-]+)/g)];
    assert.equal(icons.length, 1, '每个设置栏目都有一个独立的装饰性图标');
    return icons[0][1];
  });
  assert.equal(new Set(glyphs).size, tabs.length, '各栏目按功能区分图标');
  assert.match(html, /id="settings-tab-projects"/);
  assert.match(html, /data-section="appearance"/);
  assert.equal(settingsNavigationTab('generation'), 'models'); assert.equal(settingsNavigationTab('language'), 'developer');
  assert.equal(settingsNavigationTab('skills'), 'skills');
});

test('导航搜索支持名称、说明与英文分类，空结果和原分类保持明确', () => {
  assert.ok(filterSettingsNavigation('').length > 0);
  assert.deepEqual(filterSettingsNavigation(' 字号 ').flatMap(group => group.ids), ['appearance']);
  assert.ok(filterSettingsNavigation('MCP').flatMap(group => group.ids).includes('skills'));
  assert.ok(filterSettingsNavigation('内存').flatMap(group => group.ids).includes('general'));
  assert.ok(filterSettingsNavigation('API Key').flatMap(group => group.ids).includes('models'));
  assert.deepEqual(filterSettingsNavigation('missing-keyword'), []);
});

test('技能条目区分四类来源，总开关不覆盖原来的逐项配置', () => {
  const entries = skillCatalogEntries(settings, project);
  for (const kind of ['builtin', 'user', 'project', 'mcp']) assert.ok(entries.some(item => item.kind === kind));
  const off = skillCatalogEntries({ ...settings, skillsEnabled: false }, project);
  assert.ok(off.filter(item => item.kind !== 'mcp').every(item => !item.enabled));
  assert.equal(off.find(item => item.kind === 'mcp')?.enabled, true);
  assert.equal(settings.userSkills[0].enabled, true);
  const builtin = entries.find(item => item.kind === 'builtin')!;
  assert.equal(skillCatalogEntries({ ...settings, disabledBuiltinSkills: [builtin.sourceId] }, [])[0].enabled, false);
});

test('分类及搜索不混淆自定义技能与MCP，未匹配时不补造数据', () => {
  const entries = skillCatalogEntries(settings, project);
  assert.equal(filterSkillCatalog(entries, 'all', '').length, entries.length);
  assert.ok(filterSkillCatalog(entries, 'skills', '').every(item => item.kind !== 'mcp'));
  assert.equal(filterSkillCatalog(entries, 'mcp', '').length, 1);
  assert.equal(filterSkillCatalog(entries, 'user', ' DOCUMENT ').length, 1);
  assert.deepEqual(filterSkillCatalog(entries, 'all', '不存在的技能'), []);
});

test('逐项启停只修改对应配置，项目统一发现和总开关关闭时明确拒绝', () => {
  const before = JSON.stringify(settings), entries = skillCatalogEntries(settings, project);
  const builtin = entries.find(item => item.kind === 'builtin')!, user = entries.find(item => item.kind === 'user')!;
  const mcp = entries.find(item => item.kind === 'mcp')!, projectSkill = entries.find(item => item.kind === 'project')!;
  const disabled = skillCatalogTogglePatch(settings, builtin, false);
  assert.ok(disabled.disabledBuiltinSkills?.includes(builtin.sourceId));
  assert.ok(!skillCatalogTogglePatch({ ...settings, ...disabled }, builtin, true).disabledBuiltinSkills?.includes(builtin.sourceId));
  assert.equal(skillCatalogTogglePatch(settings, user, false).userSkills?.[0].enabled, false);
  assert.equal(skillCatalogTogglePatch(settings, mcp, false).mcpServers?.[0].enabled, false);
  assert.throws(() => skillCatalogTogglePatch(settings, projectSkill, true), /统一管理/);
  assert.throws(() => skillCatalogTogglePatch({ ...settings, skillsEnabled: false }, user, true), /总开关/);
  assert.equal(JSON.stringify(settings), before);
});

test('列表开关独立可访问，MCP启用不能冒充已连接，图标有稳定回退', () => {
  const entry = skillCatalogEntries(settings, []).find(item => item.kind === 'mcp')!;
  const html = renderToStaticMarkup(<SkillCatalogCard entry={entry} selected disabled={false} onSelect={() => {}} onToggle={() => {}} />);
  assert.match(html, /role="switch"/); assert.match(html, /连接状态未检测/); assert.doesNotMatch(html, />已连接</);
  const open = html.match(/<button[^>]*skills-card-open[\s\S]*?<\/button>/)?.[0];
  assert.ok(open); assert.doesNotMatch(open, /role="switch"/);
  for (const connected of [true, false]) {
    const card = renderToStaticMarkup(<SkillCatalogCard entry={entry} selected={false} disabled connected={connected} onSelect={() => {}} onToggle={() => {}} />);
    assert.ok(card.includes(connected ? '已连接' : '未连接')); assert.match(card, /disabled=""/);
  }
  for (const [name, tone] of [['control-browser', 'green'], ['Word docx', 'blue'], ['ordinary', 'blue']]) {
    assert.equal(skillCatalogVisual({ kind: 'builtin', name, description: '' }).tone, tone);
  }
  assert.equal(skillCatalogVisual(entry).tone, 'violet');
});

test('布局使用全屏背景层级、桌面三栏和减少动画偏好，旧技能跳转已移除', () => {
  const css = readFileSync(new URL('../components/settings-shell.css', import.meta.url), 'utf8');
  const skills = readFileSync(new URL('../components/agent-skills-workspace.css', import.meta.url), 'utf8');
  const modals = readFileSync(new URL('../components/Modals.tsx', import.meta.url), 'utf8');
  assert.match(css, /\.settings-workspace \{ position: fixed; inset: 34px 0 0/);
  assert.match(css, /grid-template-columns: 240px minmax\(0, 1fr\)/);
  assert.match(css, /prefers-reduced-motion/); assert.match(skills, /minmax\(300px, 36%\)/);
  assert.doesNotMatch(modals, /打开 Agent 技能 · 管理 Skills 与 MCP/);
  assert.match(modals, /settingsTab === 'appearance'/); assert.match(modals, /<AgentSkillsWorkspace embedded/);
  assert.ok(modals.includes('key={`daily-memory:${state.workspacePath}`}'));
  assert.ok(modals.includes('key={`knowledge:${state.workspacePath}`}'));
});

test('设置工作区使用独立灰阶、紧凑行距与圆润开关，保留浅色和无障碍焦点', () => {
  const css = readFileSync(new URL('../components/settings-shell.css', import.meta.url), 'utf8');
  assert.match(css, /--settings-content-max: 896px/);
  assert.match(css, /--canvas: #111115/); assert.match(css, /--surface-1: #1a1a20/);
  assert.match(css, /\.settings-workspace\.modal-settings \.set-row \{ min-height: 52px; padding: 14px 0/);
  const foundation = readFileSync(new URL('../components/settings-foundation.css', import.meta.url), 'utf8');
  assert.match(foundation, /width: 32px; height: 16px; min-height: 16px/);
  assert.doesNotMatch(css, /\.settings-workspace \.cg-switch \{ width:/);
  assert.match(css, /data-theme="light"/); assert.match(css, /forced-colors: active/);
  assert.match(css, /\.settings-workspace \.settings-nav-icon/);
});
