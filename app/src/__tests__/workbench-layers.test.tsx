import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { enhancePromptDraft } from '../api/promptEnhancement';
import { applyEvents, type Snapshot } from '../ideWorkbench/protocol';
import { inspectIdeWorkspace } from '../api/ideInspection';
Object.assign(globalThis, { React });
const { ComposerToolbar, ComposerSlot } = await import('../components/ComposerFrame');
const { PanelTabs } = await import('../ideWorkbench/PanelTabs');
const { ConversationTabs } = await import('../ideWorkbench/ConversationTabs');
const { About } = await import('../ideWorkbench/About');
const { PromptEnhancer } = await import('../components/PromptEnhancer');
const { ChatFileDialog } = await import('../components/ChatFileDialog');
const { ComposerActions } = await import('../ideWorkbench/ComposerActions');
const { AppProvider } = await import('../store/store');
const { GitHistoryPanel } = await import('../components/GitHistoryPanel');

test('提示词增强保留原文、可重复采用且拒绝空输入和超长输入', () => {
  const source = '修复历史读取，保留引用和附件\nconst value = "代码";';
  const value = enhancePromptDraft(source);
  assert.ok(value.includes(source)); assert.ok(value.includes('## 执行与验收'));
  assert.equal(enhancePromptDraft(value), value);
  assert.throws(() => enhancePromptDraft(' \n '), /先输入/);
  assert.throws(() => enhancePromptDraft('a'.repeat(12001)), /输入较长/);
  assert.ok(enhancePromptDraft('a'.repeat(12000)).includes('a'.repeat(12000)));
});

test('共用工具栏结构保持模型、增强与执行顺序，宿主动作保留独立槽位', () => {
  const html = renderToStaticMarkup(<ComposerToolbar><ComposerSlot name="project">项目</ComposerSlot><ComposerSlot name="shortcuts">添加</ComposerSlot>
    <ComposerSlot name="models"><button>模型</button><button>增强提示词</button><button>执行模式</button></ComposerSlot><ComposerSlot name="submit">发送</ComposerSlot></ComposerToolbar>);
  assert.match(html, /ctrl-project/); assert.match(html, /ctrl-models/);
  assert.ok(html.indexOf('模型') < html.indexOf('增强提示词') && html.indexOf('增强提示词') < html.indexOf('执行模式'));
});

test('最后一个一级标签不显示关闭或删除共享对话，二级对话独立展示', () => {
  const panels = [{ id:'tab-a',label:'工作台',sessionId:'one',selected:true,closeable:true }];
  const single = renderToStaticMarkup(<PanelTabs panels={panels} />);
  assert.ok(!single.includes('关闭标签页')); assert.ok(!single.includes('删除此对话'));
  const multiple = renderToStaticMarkup(<PanelTabs panels={[...panels,{ id:'tab-b',label:'审查',selected:false,closeable:true }]} />);
  assert.doesNotMatch(multiple,/关闭标签页 工作台/);
  const snapshot = { conversations:[{id:'c1',label:'分析',sessionId:'one',selected:true},{id:'c2',label:'修复',sessionId:'two',selected:false}] } as Snapshot;
  const secondary = renderToStaticMarkup(<ConversationTabs snapshot={snapshot} />);
  assert.match(secondary,/当前标签内的对话/); assert.doesNotMatch(secondary,/当前标签新建对话/); assert.match(secondary,/分析/); assert.match(secondary,/修复/);
});

test('每轮文件检查点独立归属，流式结束和重载保留身份', () => {
  const turns = applyEvents([], [{type:'turn',text:'第一轮'},{type:'text',text:'完成一'},{type:'result',checkpointId:'run-one'},
    {type:'turn',text:'第二轮'},{type:'text',text:'完成二'},{type:'result',checkpointId:'run-two'}]);
  assert.equal(turns[0].checkpointRunId,'run-one'); assert.equal(turns[1].checkpointRunId,'run-two');
  const loaded = applyEvents([], [{type:'history',data:{sessionId:'one',revision:'native:hash',before:null,messages:[
    {role:'user',text:'第一轮'},{role:'assistant',text:'结果',checkpointRunId:'run-one'}]}}]);
  assert.equal(loaded[0].checkpointRunId,'run-one');
  assert.equal(applyEvents(loaded,[{type:'clear'},{type:'turn',text:'新对话'}])[0].checkpointRunId,undefined);
});

test('历史投影包含本轮检查点但不泄漏内部路径或其他模型配置', async () => {
  const result = await inspectIdeWorkspace({operation:'history',workspace:'D:/fixture/project',sessionId:'one'}, {
    read:async()=>JSON.stringify({work:[{id:'one',workspacePath:'D:/fixture/project',messages:[{t:'agent',text:'结论',checkpointRunId:'run-one'}]}]}), configuredModels:()=>[],
  });
  assert.equal('messages' in result && result.messages[0].checkpointRunId,'run-one');
  assert.ok(!JSON.stringify(result).includes('apiKey'));
});

test('关于页展示插件和运行时版本，复用分页版本历史', () => {
  const html = renderToStaticMarkup(<About pluginVersion="0.0.0.5" runtime="0.0.5.51" />);
  assert.match(html,/0\.0\.0\.5/); assert.match(html,/0\.0\.5\.51/); assert.match(html,/版本历史/);
  const missing = renderToStaticMarkup(<About />);
  assert.match(missing,/未提供版本/);assert.match(missing,/尚未连接/);
});

test('无浏览器DOM与缺少挂载容器时，轻量控件可生成初始结构', () => {
  assert.doesNotThrow(()=>renderToStaticMarkup(<PromptEnhancer draft="需求" onChange={()=>{}} />));
  assert.doesNotThrow(()=>renderToStaticMarkup(<ChatFileDialog path="" onClose={()=>{}}>本地预览</ChatFileDialog>));
  assert.doesNotThrow(()=>renderToStaticMarkup(<PanelTabs native panels={[{id:'only',label:'标签',selected:true,closeable:false}]} />));
  // 只提供空的宿主查找，验证控件缺少挂载容器时仍能生成初始结构；不模拟真实浏览器验收。
  Object.assign(globalThis,{document:{getElementById:()=>null,querySelector:()=>null}});
  try {
    assert.match(renderToStaticMarkup(<ComposerActions english onReference={()=>{}} onInsert={()=>{}} />),/aria-label="更多输入操作"/);
    assert.doesNotThrow(()=>renderToStaticMarkup(<ComposerActions english={false} onAttach={()=>{}} onReference={()=>{}} onInsert={()=>{}} />));
    assert.doesNotThrow(()=>renderToStaticMarkup(<PromptEnhancer draft="" disabled onChange={()=>{}} />));
    assert.doesNotThrow(()=>renderToStaticMarkup(<ChatFileDialog path="demo.ts" onClose={()=>{}}>空宿主</ChatFileDialog>));
  } finally {delete (globalThis as {document?:unknown}).document;}
});

test('原生修订与非法检查点的历史投影保持明确边界', async () => {
  const saved={work:[{id:'one',workspacePath:'D:/fixture/project',messages:[{t:'text',text:'结果',checkpointRunId:'../invalid'}]}],nativeRevisions:{one:'native:exact'}};
  const result=await inspectIdeWorkspace({operation:'history',workspace:'D:/fixture/project',sessionId:'one'}, {read:async()=>JSON.stringify(saved),configuredModels:()=>[]});
  assert.equal('revision' in result&&result.revision,'native:exact');assert.equal('messages' in result&&result.messages[0].checkpointRunId,undefined);
  const loaded=applyEvents([],[{type:'history',data:{before:null,messages:[{role:'assistant',text:'结果',checkpointRunId:'check',usage:{outputTokens:2}}]}}]);
  assert.equal(loaded[0].usage?.outputTokens,2);assert.equal(loaded[0].checkpointRunId,'check');
});

test('未选项目时Git历史显示可理解的空状态，不发起原生请求', () => {
  const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const storage=new Map([['codeghost.sessions','{"work":[]}'],['codeghost.prefs.v1','{}']]);
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)}});
  try {
    const html=renderToStaticMarkup(<AppProvider><GitHistoryPanel active /></AppProvider>);
    assert.match(html,/选择项目后查看本地 Git 历史/);
  } finally {if(previous)Object.defineProperty(globalThis,'localStorage',previous);else delete (globalThis as {localStorage?:unknown}).localStorage;}
});
