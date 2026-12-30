import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import { getAgentSettings, saveAgentSettings } from '../api/agentSettings';
import { reconcileLocalComponents, type LocalComponentReport as ComponentReport } from '../api/localComponentConfiguration';

const storage = new Map<string, string>();
Object.assign(globalThis, { React, window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key),
} });
const hooks = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { LocalComponentReport, LocalComponentSettings } = await import('../components/LocalComponentSettings');
const { ProjectLanguageStatus } = await import('../components/LanguageSupportSettings');
hooks.deregister();
const report: ComponentReport = { workspacePath: 'D:/project', checkedDirectories: 1, omittedDirectories: 1, warnings: ['原129个，仅检查128个，省略1个'], components: [
  { id: 'java', name: 'Java', kind: 'runtime', command: 'C:/tools/java.exe', args: [], extensions: [], source: 'local' },
  { id: 'node', name: 'Node.js', kind: 'runtime', command: 'node', args: [], extensions: [], source: 'bundled' },
  { id: 'gopls', name: 'Go LSP', kind: 'languageServer', command: 'C:/tools/gopls.exe', args: [], extensions: ['.go'], source: 'local' },
  { id: 'jdtls', name: 'Java LSP', kind: 'languageServer', command: null, args: [], extensions: ['.java'], source: null },
] };

test('识别中、关闭和失败状态可见，不把未配置冒充成功', () => {
  assert.match(renderToStaticMarkup(<LocalComponentReport state={null} />), /正在识别/);
  assert.match(renderToStaticMarkup(<LocalComponentReport state={{ status: 'disabled' }} />), /手动配置仍保留/);
  const failure = renderToStaticMarkup(<LocalComponentReport state={{ status: 'error', error: '<img src=x>' }} />);
  assert.match(failure, /role="alert"/);
  assert.ok(!failure.includes('<img'));
  assert.match(failure, /未将发现结果当作已配置/);
});

test('报告区分随包、可用命令、按需验证和未发现组件，省略明确可见', () => {
  saveAgentSettings(reconcileLocalComponents({ ...getAgentSettings(), languageServers: [] }, report));
  const full = renderToStaticMarkup(<LocalComponentReport state={{ status: 'ready', report }} />);
  for (const expected of ['本机已发现 3 项', '已自动配置 1 个语言服务器', '随包运行工具', 'SDK', '按需启动验证', '未发现 · 不自动安装', '省略1个']) {
    assert.ok(full.includes(expected), expected);
  }
  const compact = renderToStaticMarkup(<LocalComponentReport state={{ status: 'ready', report }} compact />);
  assert.ok(!compact.includes('<strong>Java LSP</strong>'));
  assert.match(compact, /另 1 项未发现/);
  assert.match(renderToStaticMarkup(<LocalComponentReport state={{ status: 'ready' }} />), /本机已发现 0 项/);
});

test('设置提供自动识别开关和刷新，但没有安装或执行项目入口', () => {
  const html = renderToStaticMarkup(<LocalComponentSettings workspacePath="" />);
  assert.match(html, /自动配置已发现组件/);
  assert.match(html, /aria-label="自动配置范围"/);
  assert.match(html, /<input type="checkbox" checked=""/);
  assert.match(html, /disabled/);
  assert.ok(!html.includes('安装组件</button>'));
  assert.ok(!html.includes('执行项目</button>'));
  assert.match(html, /普通Shell使用本机环境.*可选容器.*不需要云服务器/);
  assert.match(html, /Docker Desktop或Podman.*不会安装服务或下载镜像/);
  assert.match(html, /配置本地容器（可选）/);
  assert.match(html, /我信任此本机引擎与镜像/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>检查本机引擎与镜像<\/button>/);
  assert.match(html, /固定网络关闭.*不会挂载其他宿主目录/);
});

test('输入区明确区分项目语言与本机组件，空项目不显示伪识别', () => {
  assert.equal(renderToStaticMarkup(<ProjectLanguageStatus workspacePath="" index={null} />), '');
  const html = renderToStaticMarkup(<ProjectLanguageStatus workspacePath="D:/project" index={{ workspace_path: 'D:/project', files: 1, symbols: 1,
    changed_files: 1, last_updated_ms: 1, languages: [{ language: 'Java', support: 'exact', files: 1, symbols: 1, heuristic_files: 0, limited_files: 0 }] }} />);
  assert.match(html, /项目语言：Java/);
  assert.match(html, /不代表本机已安装相应运行环境/);
  assert.match(html, /重新识别本机组件/);
});
