import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Snapshot } from '../ideWorkbench/protocol';
import { applyWorkbenchTheme } from '../ideWorkbench/WorkbenchTheme';
Object.assign(globalThis, { React });
const { PanelState } = await import('../ideWorkbench/PanelState');
const { PanelTabs } = await import('../ideWorkbench/PanelTabs');
const { ContextIndicator } = await import('../ideWorkbench/ContextIndicator');

test('IDE配色接收安全颜色，旧宿主与显式深浅主题清除陈旧值', () => {
  const values = new Map<string,string>();
  const root = { dataset: {}, style: { fontSize: '', setProperty: (key:string,value:string)=>values.set(key,value), removeProperty: (key:string)=>values.delete(key) } } as unknown as HTMLElement;
  const app = { dataset: {} } as HTMLElement;
  const snapshot = { settings: { theme: 'ide', fontSize: 14, accent: '#54a8ef' }, ideDark: true,
    themeColors: { background: '#262a31', editorBackground: '#20242b', foreground: '#ddeeff', muted: '#8899aa',
      border: '#445566', inputBackground: '#303640', selection: '#3b506e', accent: '#7ca8e8' } } as Snapshot;
  applyWorkbenchTheme(snapshot,root,app);
  assert.equal(root.dataset.theme,'dark');assert.equal(app.dataset.theme,'dark');assert.equal(values.get('--ide-background'),'#262a31');assert.equal(values.get('--accent'),'#7ca8e8');
  applyWorkbenchTheme({...snapshot,settings:{...snapshot.settings,theme:'light'}},root,app);
  assert.equal(values.has('--ide-background'),false);assert.equal(values.get('--accent'),'#54a8ef');assert.equal(root.dataset.theme,'light');
  applyWorkbenchTheme({...snapshot,themeColors:undefined,ideDark:false},root,app);
  assert.equal(root.dataset.theme,'light');assert.equal(values.has('--ide-foreground'),false);
  applyWorkbenchTheme({...snapshot,themeColors:{...snapshot.themeColors!,background:'url(https://invalid.test)',accent:'bad'},settings:{...snapshot.settings,accent:'bad'}},root,app);
  assert.equal(values.has('--ide-background'),false);assert.equal(values.get('--accent'),'#54a8ef');
});

test('错误与等待为16px图标的内联状态，空记录仍有可读兜底', () => {
  const error=renderToStaticMarkup(<PanelState kind="error" title="本地记录读取失败" description="请重试" onRetry={()=>assert.fail('渲染不触发查询')} />);
  assert.match(error,/ide-inline-state is-error/);assert.match(error,/role="alert"/);assert.match(error,/width="16"/);assert.match(error,/重试读取/);
  assert.doesNotMatch(error,/ide-panel-state|width="28"/);
  assert.match(renderToStaticMarkup(<PanelState kind="loading" title="读取中" />),/ide-inline-state is-loading/);
  assert.match(renderToStaticMarkup(<PanelState title="暂无记录" />),/暂无记录/);
});

test('面板标签只暴露当前项目，关闭与恢复收进右键菜单且最后标签不显示关闭', () => {
  assert.equal(renderToStaticMarkup(<PanelTabs />),'');
  assert.equal(renderToStaticMarkup(<PanelTabs panels={[]} />),'');
  assert.doesNotMatch(renderToStaticMarkup(<PanelTabs panels={[{id:'only',label:'会话1',selected:true,closeable:true}]} />),/关闭面板 会话1/);
  const html=renderToStaticMarkup(<PanelTabs panels={[{id:'a',label:'会话1',selected:true,closeable:false},{id:'b',label:'会话2',selected:false,closeable:true}]} />);
  assert.equal((html.match(/role="tab"/g)??[]).length,2);assert.equal((html.match(/tabindex="0"/g)??[]).length,1);
  assert.doesNotMatch(html,/关闭面板 会话2/);assert.doesNotMatch(html,/关闭面板 会话1/);
});

test('容量与用量可见且可聚焦，未收到回执时明确尚未测量', () => {
  assert.match(renderToStaticMarkup(<ContextIndicator english={false} />),/上下文尚未测量/);
  const html=renderToStaticMarkup(<ContextIndicator english={false} context={{usedTokens:2000,estimated:true,limitTokens:128000}} usage={{inputTokens:20,outputTokens:5,estimated:true}} />);
  assert.match(html,/aria-description="上下文 ≈2,000 \/ 128,000 · 用量 ≈25 Tokens"/);assert.match(html,/<button/);assert.match(html,/width="20"/);
  assert.doesNotMatch(html,/>128,000|>25 Tokens/);
  const contextOnly=renderToStaticMarkup(<ContextIndicator english context={{usedTokens:0,estimated:false}} />);
  assert.match(contextOnly,/aria-description="Context 0"/);
  const usageOnly=renderToStaticMarkup(<ContextIndicator english usage={{estimated:false}} />);
  assert.match(usageOnly,/aria-description="Usage — Tokens"/);
});
