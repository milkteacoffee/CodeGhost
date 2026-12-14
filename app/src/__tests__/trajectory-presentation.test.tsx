import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { DevelopmentProcessFrame, TrajectoryList, TrajectoryItem, DevelopmentProcessRow } from '../components/DevelopmentProcessFrame';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import { AIMessage, AssistantConclusion } from '../components/MessageList';
import { TurnStatus } from '../components/TurnStatus';
import { turnStatus } from '../lib/turnStatus';
import { createActivityStore, type RunActivity, type ActivityPhase } from '../api/agentActivity';
import type { Message } from '../data/types';
Object.assign(globalThis,{React});

test('时间线头部覆盖运行、等待、完成和异常状态，单一按钮可访问',()=>{
  assert.equal(TrajectoryList,DevelopmentProcessFrame);assert.equal(TrajectoryItem,DevelopmentProcessRow);
  const cases: Array<[boolean,ActivityPhase,string]>=[[false,'reading','running'],[false,'thinking','waiting'],
    [false,'waiting','waiting'],[false,'responding','running'],[false,'stopping','running'],
    [true,'done','complete'],[true,'error','attention'],[true,'stopped','attention'],[true,'attention','attention']];
  for(const [ended,phase,state]of cases){
    const html=renderToStaticMarkup(<DevelopmentProcessFrame open onOpenChange={()=>undefined} ended={ended} phase={phase}
      elapsed="38.1秒" statistics={<span>2次操作</span>} status="本轮最新动作"><span>工具记录</span></DevelopmentProcessFrame>);
    assert.ok(html.includes(`data-state="${state}"`));assert.ok(html.includes('38.1秒'));assert.ok(html.includes('工具记录'));
    assert.equal((html.match(/<button\b/g)||[]).length,1);
    assert.equal((html.match(/本轮最新动作/g)||[]).length, ended ? 0 : 1);
    const heading = html.slice(html.indexOf('class="development-heading"'), html.indexOf('class="development-process-body"'));
    assert.doesNotMatch(heading, /本轮最新动作/);
    if (!ended) assert.ok(html.indexOf('本轮最新动作') > html.indexOf('工具记录'));
  }
});

test('AIMessage拥有整轮唯一动态尾；摘要、正文、结果和操作后才展示，纯正文生成中也保留', () => {
  const activity: RunActivity = { runId: 9, workspacePath: 'D:/fixture', startedAt: 1, updatedAt: 2,
    ended: false, phase: 'thinking', detail: '等待模型响应', completedTools: 0, failedTools: 0, blockedTools: 0,
    omittedEntries: 0, entries: [] };
  for (const phase of ['thinking', 'responding'] as const) {
    const trace = { ...activity, phase };
    const live = renderToStaticMarkup(<AIMessage live tail={<TurnStatus activity={trace} live />}>
      <DevelopmentActivity activity={trace} thinking="最新一段摘要" thinkingLive={phase === 'thinking'} embedded tailOwned />
      <AssistantConclusion text="完整正文"><div>本轮结果审查</div><button>正文操作</button></AssistantConclusion>
    </AIMessage>);
    assert.doesNotMatch(live, /class="development-timeline"/);
    assert.equal((live.match(/development-active-node/g) || []).length, 1);
    assert.ok(live.indexOf('assistant-turn-tail') > live.indexOf('正文操作'));
    assert.ok(live.indexOf('assistant-turn-tail') > live.indexOf('最新一段摘要'));
    assert.match(live, phase === 'responding' ? /模型正在回复/ : /等待模型响应/);
    assert.match(live, /<\/footer><\/article>$/);
  }
  const ended = renderToStaticMarkup(<AIMessage tail={<TurnStatus activity={{ ...activity, ended: true, phase: 'done' }}
    result={{ t: 'agent', text: '完成回复' }} />}>
    <DevelopmentActivity activity={{ ...activity, ended: true, phase: 'done' }} thinking="摘要" embedded tailOwned />
    <AssistantConclusion text="完成回复" />
  </AIMessage>);
  assert.match(ended, /data-open="false"/);
  assert.doesNotMatch(ended, /development-process-body/);
  assert.doesNotMatch(ended, /assistant-turn-tail|已回复/);
});

test('原始历史技能名、文件路径和命令共用时间线，不把工具结果当结论折叠',()=>{
  const base={kind:'tool' as const,phase:'reading' as const,status:'completed' as const,startedAt:1000,finishedAt:2000};
  const longCommand='node '+ '--read-only '.repeat(40)+'end.mjs';
  const activity: RunActivity={runId:5,workspacePath:'D:/fixture',startedAt:1000,updatedAt:2000,ended:false,
    phase:'thinking',detail:'正在等待模型响应',completedTools:4,failedTools:0,blockedTools:0,omittedEntries:0,entries:[
      {...base,id:1,tool:'read_skill',label:'read_skill',file:'skills/安全/SKILL.md'},
      {...base,id:2,tool:'replace_text',label:'替换代码',file:'src/example.ts'},
      {...base,id:3,tool:'exec_command',label:'执行命令',commandEvidence:{command:longCommand,cwd:'D:/fixture',sandboxed:true,truncated:false}},
      {...base,id:4,tool:'unknown_tool',label:'原始扩展动作'},
    ]};
  const html=renderToStaticMarkup(<DevelopmentActivity activity={activity} embedded/>);
  assert.match(html,/读取技能/);assert.match(html,/修改文件/);assert.match(html,/运行命令/);assert.ok(html.includes(longCommand));
  assert.match(html,/原始扩展动作/);assert.match(html,/等待模型继续/);assert.doesNotMatch(html,/run-progress-notice/);
  assert.equal((html.match(/class="development-process-toggle"/g)||[]).length,1);
  const history=renderToStaticMarkup(<DevelopmentActivity activity={{...activity,ended:true,phase:'done'}} embedded/>);
  assert.doesNotMatch(history,/development-timeline/);assert.match(history,/执行记录/);
});

test('真实begin阶段立即可见；并行工具及工具后等待均投影真实回执，不将returned当任务通过', () => {
  let time = 100;
  const store = createActivityStore(() => time++);
  const handle = store.begin('session:live', 'D:/fixture');
  const initial = store.get('session:live')!;
  assert.equal(initial.ended, false);
  assert.equal(initial.phase, 'thinking');
  assert.equal(initial.entries[0].kind, 'phase');
  assert.equal(initial.entries[0].status, 'running');
  assert.equal(turnStatus(initial)?.active, 0, '阶段节点不计为活跃工具');
  const initialHtml = renderToStaticMarkup(<TurnStatus activity={initial} />);
  assert.match(initialHtml, /正在准备本次任务/);
  assert.match(initialHtml, /data-live="true"/);
  const first = { name: 'read_file', arguments: { path: 'src/main.java' } };
  const second = { name: 'read_file', arguments: { path: 'src/helper.java' } };
  handle.toolStarted(first); handle.toolStarted(second);
  assert.match(turnStatus(store.get('session:live'))!.label, /正在执行 2 项操作/);
  assert.equal(turnStatus(store.get('session:live'))!.active, 2);
  handle.toolFinished(first, { success: true });
  assert.equal(turnStatus(store.get('session:live'))!.active, 1);
  handle.toolFinished(second, { success: true });
  assert.equal(store.get('session:live')!.entries.filter(entry => entry.kind === 'tool' && entry.status === 'running').length, 0);
  // Chat的真实onToolResult在存储回执后显式publish下一阶段，store本身不猜模型生命周期。
  handle.publish({ phase: 'thinking', detail: '工具执行结束，准备下一步' });
  const waiting = store.get('session:live')!;
  assert.equal(waiting.ended, false);
  assert.equal(waiting.phase, 'thinking');
  assert.match(turnStatus(waiting)!.label, /操作已结束，等待模型继续/);
  assert.doesNotMatch(turnStatus(waiting)!.label, /通过|已完成/);
  handle.publish({ phase: 'responding', detail: '生成最终正文' });
  assert.equal(turnStatus(store.get('session:live'))!.label, '模型正在回复');
  handle.finish('done', '工具已返回');
  assert.equal(turnStatus(store.get('session:live'), { t: 'agent', text: '测试全部通过（仅模型声称）' })!.label,
    '执行结束 · 未独立验证');
});

test('状态尾覆盖失败、停止、待核对与未知历史；独立验证证据不被模型文本替代', () => {
  const base: RunActivity = { runId: 12, workspacePath: 'D:/fixture', startedAt: 1, updatedAt: 2,
    ended: true, phase: 'done', detail: '', completedTools: 2, failedTools: 0, blockedTools: 0, omittedEntries: 0, entries: [] };
  const result: Message = { t: 'agent', text: '模型声称成功' };
  const cases: Array<[RunActivity | undefined, Message | undefined, string, RegExp]> = [
    [base, result, 'done', /未独立验证/],
    [base, { ...result, verification: { status: 'passed' } }, 'done', /本轮结束 · 验证通过/],
    [{ ...base, phase: 'error' }, result, 'error', /本轮失败/],
    [{ ...base, phase: 'stopped', interrupted: true }, result, 'stopped', /本轮已停止/],
    [{ ...base, phase: 'attention' }, result, 'attention', /有待核对记录/],
    [base, { ...result, partialResponse: true }, 'attention', /本轮未完成/],
    [base, { ...result, taskInterruption: 'execution-limit' }, 'attention', /本轮未完成/],
    [base, { ...result, verification: { status: 'failed' } }, 'attention', /验证失败/],
    [base, { ...result, verification: { status: 'not-run' } }, 'attention', /待验证/],
    [base, undefined, 'attention', /结果未确认/],
    [undefined, { t: 'error', text: '请求失败' }, 'error', /本轮失败/],
  ];
  for (const [activity, message, phase, label] of cases) {
    const status = turnStatus(activity, message)!;
    assert.equal(status.phase, phase);
    assert.match(status.label, label);
    const html = renderToStaticMarkup(<TurnStatus activity={activity} result={message} />);
    assert.equal(html, '', '终态仍可投影到 Header，但不再产生重复尾部状态');
  }
  assert.equal(renderToStaticMarkup(<TurnStatus />), '', '无证据时不编造历史成功');
});

test('停止请求及迟到工具回执不重启动态尾，tailOwned剥离内部状态但保留完整工具证据', () => {
  let time = 100;
  const store = createActivityStore(() => time++);
  const handle = store.begin('session:stop', 'D:/fixture');
  const tool = { name: 'read_file', arguments: { path: 'src/main.java' } };
  handle.toolStarted(tool);
  handle.publish({ phase: 'stopping', detail: '正在停止任务' });
  handle.toolFinished(tool, { success: true });
  const stopping = store.get('session:stop')!;
  assert.equal(stopping.phase, 'stopping');
  assert.equal(turnStatus(stopping)!.label, '正在停止任务');
  handle.finish('stopped', '任务已停止');
  handle.toolFinished(tool, { success: true });
  const stopped = store.get('session:stop')!;
  assert.equal(stopped.phase, 'stopped'); assert.equal(stopped.ended, true);
  assert.equal(turnStatus(stopped)!.live, false);
  const live = { ...stopped, ended: false, phase: 'thinking' as const };
  const trace = renderToStaticMarkup(<DevelopmentActivity activity={live} tailOwned disclosureKey="scope:test:stop" embedded />);
  assert.match(trace, /读取文件/);
  assert.match(trace, /main.java/);
  assert.doesNotMatch(trace, /development-active-node|role="status"|等待模型继续/);
  const collapsed = renderToStaticMarkup(<AIMessage tail={<TurnStatus activity={stopped} />}>
    <DevelopmentActivity activity={stopped} tailOwned embedded />
    <AssistantConclusion text="停止前保留的完整正文" />
  </AIMessage>);
  assert.doesNotMatch(collapsed, /development-process-body/);
  assert.doesNotMatch(collapsed, /assistant-turn-tail|本轮已停止/);
  assert.match(collapsed, /<\/div><\/article>$/);
});
