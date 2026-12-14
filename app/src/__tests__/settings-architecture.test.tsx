import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { settingsContentTab, visibleSettingsTab } from '../api/settingsViewPrefs';
Object.assign(globalThis, { React });
const { filterSettingsNavigation, settingsNavigationTab } = await import('../components/SettingsNavigation');
const { SettingRow } = await import('../components/SettingRow');
const { DiagnosticsSection } = await import('../components/DiagnosticsSection');
const { McpConnectorCatalog } = await import('../components/McpConnectorCatalog');
const { Activity } = await import('lucide-react');

test('旧 MCP 地址始终进入技能仓库，导航搜索只保留单一管理入口', () => {
  assert.equal(settingsContentTab('mcp'), 'skills');
  assert.equal(settingsNavigationTab('mcp'), 'skills');
  for (const advanced of [true, false]) assert.equal(visibleSettingsTab('mcp', advanced), 'skills');
  assert.deepEqual(filterSettingsNavigation('MCP').flatMap(group => group.ids), ['skills']);
  assert.deepEqual(filterSettingsNavigation('审计').flatMap(group => group.ids), ['skills']);
  assert.equal(settingsContentTab('developer'), 'language');
  assert.equal(settingsContentTab('generation'), 'models');
  assert.equal(settingsContentTab('about'), 'about');
});

test('诊断卡片与横向设置行共享容器，主操作保持头部右侧', () => {
  const html = renderToStaticMarkup(<DiagnosticsSection title="诊断与沙箱" icon={Activity} actions={<button>运行诊断</button>}>
    <SettingRow title="命令隔离" description="本机确认后开启"><button role="switch" aria-checked="false">开关</button></SettingRow>
  </DiagnosticsSection>);
  assert.match(html, /settings-card diagnostics-card/);
  assert.match(html, /setting-card-row/);
  assert.match(html, /setting-card-copy/);
  assert.match(html, /setting-card-actions/);
  assert.ok(html.indexOf('运行诊断') < html.indexOf('</header>'));
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /hidden=""[^>]*class="settings-disclosure-body"/);
  assert.ok(html.indexOf('运行诊断') > html.indexOf('</h3>'), '操作与折叠按钮并列，不嵌套交互元素');
  assert.doesNotMatch(html, /border-t|first:pt-0/);
});

test('连接器预设保留前置与范围，不在渲染期间连接或执行程序', () => {
  const html = renderToStaticMarkup(<McpConnectorCatalog servers={[]} onAdd={() => assert.fail('SSR 不得安装')} />);
  assert.match(html, /连接器目录/); assert.match(html, /访问范围/); assert.match(html, /前置/);
  assert.match(html, /settings-disclosure-trigger/);
  const read = (name: string) => readFileSync(new URL('../components/' + name, import.meta.url), 'utf8');
  assert.doesNotMatch(read('Modals.tsx'), /MCP 工具与审计|settingsTab === 'mcp'|saveMcpAudit|loadMcpHeaders/);
  assert.match(read('AgentSkillsWorkspace.tsx'), /<McpAuditSettings/);
  assert.match(read('AgentSkillsWorkspace.tsx'), /<McpConnectorCatalog/);
  assert.match(read('McpServerDetails.tsx'), /connectMcpServer\(\{ \.\.\.server, headers: '' \}, workspacePath\)/);
  assert.match(read('McpServerDetails.tsx'), /onChange\(\{ oauthClientId \}\)/);
});
