import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { assistantPresentation, assistantReplyInProcess, mergeAssistantThinking } from '../lib/assistantPresentation';
import { DevelopmentProcessFrame, DevelopmentProcessRow } from '../components/DevelopmentProcessFrame';
import { AssistantContent } from '../components/AssistantContent';
Object.assign(globalThis, { React });

test('供应商字段与正文思考合为一份，独立摘要保留，结论和代码内标签不丢失', () => {
  assert.equal(mergeAssistantThinking(['', '先分析', '先分析再测试', '先分析', '核对结果']), '先分析再测试\n\n核对结果');
  const text='<think>先分析再测试</think>\n\n# 完整结论\n\n```xml\n<think>代码示例</think>\n```';
  const view=assistantPresentation(text,'<think>先分析</think>');
  assert.equal(view.thinking,'先分析再测试'); assert.equal(view.pending,false);
  assert.match(view.body,/# 完整结论/); assert.match(view.body,/<think>代码示例<\/think>/);
  const live=assistantPresentation('<think>还在分析','还在',true);assert.equal(live.thinking,'还在分析');assert.equal(live.body,'');assert.equal(live.pending,true);
  assert.deepEqual(assistantPresentation(''),{thinking:'',body:'',pending:false});
  const hidden=renderToStaticMarkup(<AssistantContent text="<think>只进入过程</think>\n\n正文完整" hideThinking />);
  assert.doesNotMatch(hidden,/reasoning-panel|只进入过程/);assert.match(hidden,/正文完整/);
});

test('仅运行中等待或工具阶段收起暂存进展，输出、最终与中断结论完整保留', () => {
  for(const phase of [undefined,'starting','thinking','tool','approval'])assert.equal(assistantReplyInProcess(true,phase),true);
  for(const phase of ['responding','done','error','unknown'])assert.equal(assistantReplyInProcess(true,phase),false);
  for(const phase of [undefined,'tool','thinking','done','error'])assert.equal(assistantReplyInProcess(false,phase),false);
});

test('双端共享过程受控收起时不挂载原文，唯一头部入口与失败状态仍可见', () => {
  const common={open:false,onOpenChange:()=>assert.fail('渲染不能改变状态'),ended:false,phase:'thinking',status:'正在分析',statistics:<span>1 次未确认完成</span>};
  const closed=renderToStaticMarkup(<DevelopmentProcessFrame {...common}><pre>敏感过程原文</pre></DevelopmentProcessFrame>);
  assert.match(closed,/查看过程/);assert.match(closed,/1 次未确认完成/);assert.doesNotMatch(closed,/敏感过程原文|development-process-body/);
  const open=renderToStaticMarkup(<DevelopmentProcessFrame {...common} open ended phase="error" status={undefined}><pre>真实工具结果</pre></DevelopmentProcessFrame>);
  assert.match(open,/执行记录/);assert.match(open,/真实工具结果/);assert.match(open,/收起过程/);
  assert.equal((open.match(/aria-label="收起过程"/g)||[]).length,1,'仅有头部一个过程切换按钮');
  assert.doesNotMatch(open,/class="disclosure-collapse"/,'不再在底部重复收起过程');
  const row=renderToStaticMarkup(<DevelopmentProcessRow open onOpenChange={()=>undefined} label="读取文件" icon={<i/>} tail="已结束" metadata={{'data-status':'completed'}}><pre>只读内容</pre></DevelopmentProcessRow>);
  assert.match(row,/development-strip/);assert.match(row,/只读内容/);assert.match(row,/收起操作详情/);
  assert.doesNotMatch(renderToStaticMarkup(<DevelopmentProcessRow open={false} onOpenChange={()=>undefined} label="读取文件" icon={<i/>} tail="进行中"><pre>等待结果</pre></DevelopmentProcessRow>),/等待结果/);
});
