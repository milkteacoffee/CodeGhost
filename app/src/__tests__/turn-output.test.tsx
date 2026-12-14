import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { turnActivity } from '../ideWorkbench/turnActivity';
import { TurnProcess } from '../ideWorkbench/TurnProcess';
import { MessageActions } from '../ideWorkbench/MessageActions';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import { AIMessage, AssistantConclusion } from '../components/MessageList';
import { TurnStatus } from '../components/TurnStatus';
import { turnStatus } from '../lib/turnStatus';
import { applyEvents, type Turn } from '../ideWorkbench/protocol';
Object.assign(globalThis,{React});
const turn=(patch:Partial<Turn>={}):Turn=>({id:1,text:'独立测试',reply:'暂存文字',thinking:'',tools:[],attachments:[],...patch});
const actions=(value:Turn,live=false,assistant=true)=>renderToStaticMarkup(<MessageActions turn={value} live={live} assistant={assistant} onQuote={()=>undefined} onError={()=>assert.fail('静态渲染无副作用')}/>);

test('等待、思考、执行、审批和最终状态均使用PC过程组件及同一折叠规则',()=>{
  for(const phase of ['starting','thinking','responding','tool','approval','stopping','stopped','attention','error','done'] as const){
    const value=turn({phase,identity:`fixture:phase:${phase}`,reply:'',thinking:'唯一思考',tools:[{id:'a',name:'write_file',preview:'src/main.ts',summary:'已完成',success:true}]});
    const running=!['done','error','stopped','attention'].includes(phase),activity=turnActivity(value,running);
    assert.equal(renderToStaticMarkup(<TurnProcess turn={value} running={running}/>),
      renderToStaticMarkup(<DevelopmentActivity activity={activity} embedded tailOwned disclosureKey={value.identity} thinking="唯一思考" thinkingLive={running&&phase==='thinking'}/>));
  }
  assert.equal(turnActivity(turn({phase:'tool',tools:[{id:'r',name:'read_file',preview:'main.ts',summary:''}]}),true).phase,'reading');
  assert.equal(turnActivity(turn({phase:'tool',tools:[{id:'r',name:'write_file',preview:'main.ts',summary:''}]}),true).detail,'正在修改代码文件');
});

test('旧历史耗时保持未知，失败与中断真实保留，空过程不制造轨迹',()=>{
  const legacy=turnActivity(turn({tools:[{id:'r',name:'read_file',preview:'main.ts',summary:'',success:false},
    {id:'s',name:'exec_command',preview:'node --test',summary:''}]}),false);
  assert.equal(legacy.timingKnown,false);assert.equal(legacy.failedTools,1);assert.equal(legacy.entries[1].status,'interrupted');
  assert.equal(legacy.entries[1].commandEvidence,undefined);assert.equal(legacy.entries[1].timingKnown,false);
  assert.doesNotMatch(renderToStaticMarkup(<DevelopmentActivity activity={legacy} embedded/>),/development-elapsed/);
  assert.equal(renderToStaticMarkup(<TurnProcess turn={turn({reply:'',phase:'done'})} running={false}/>),'');
});

test('当前轮运行阶段与停止收尾期间均无回复操作，历史和结束后的回复可操作',()=>{
  for(const phase of ['starting','thinking','responding','tool','approval','stopping'] as const)assert.equal(actions(turn({phase})), '');
  assert.equal(actions(turn({phase:'done'}),true),'');assert.equal(actions(turn({phase:'done',reply:'  '})),'');
  for(const phase of ['done','error','stopped','attention',undefined] as const)assert.match(actions(turn({phase})),/复制回复/);
  assert.match(actions(turn({phase:'thinking'}),true,false),/复制输入/);
  assert.match(actions(turn({phase:'done'})),/从此回复新建标签页/);
});

test('子任务沿用PC网格，受阻和中断不算完成的工具',()=>{
  const value=applyEvents([], [{type:'turn'},{type:'notice',kind:'subagent',taskId:'one',title:'独立检查',status:'running'},
    {type:'notice',kind:'subagent',taskId:'two',title:'等待检查',status:'blocked'},
    {type:'notice',kind:'subagent',taskId:'three',title:'结束检查',status:'completed'}])[0];
  const active=turnActivity(value,true);assert.equal(active.entries[0].kind,'subagent');assert.equal(active.completedTools,0);
  assert.equal(active.entries[1].status,'blocked');assert.equal(active.entries[2].status,'completed');
  assert.equal(turnActivity(value,false).entries[0].status,'interrupted');
  for(const status of ['cancelled','conflict','unknown']){
    const record=applyEvents([], [{type:'turn'},{type:'notice',kind:'subagent',taskId:'one',status}])[0];
    assert.equal(turnActivity(record,true).entries[0].status,status==='cancelled'?'interrupted':status==='conflict'?'failed':'pending');
  }
});

test('并行工具尚未结束时保留执行状态，不因一个回执退回思考',()=>{
  const value=applyEvents([], [{type:'turn'},{type:'activity',stepId:'a',tool:'read_file'},
    {type:'activity',stepId:'b',tool:'write_file'},{type:'tool',stepId:'b',tool:'write_file',success:true}])[0];
  assert.equal(value.phase,'thinking');assert.equal(turnActivity(value,true).phase,'reading');
  assert.equal(turnActivity(value,true).detail,'正在读取项目上下文');
});

test('命令时间与证据只采用真实事件，结束不覆盖正文Markdown和代码中的think',()=>{
  const result=applyEvents([], [{type:'turn'}, {type:'start',at:'2026-12-06T05:00:00Z',workspace:'D:/fixture'},
    {type:'activity',stepId:'1',tool:'exec_command',preview:'node --test',startedAt:100,commandEvidence:{command:'node --test',cwd:'D:/fixture',truncated:false}},
    {type:'tool',stepId:'1',tool:'exec_command',success:true,finishedAt:140},
    {type:'result',success:true,text:'# 完整结论\n\n```xml\n<think>代码示例</think>\n```',finishedAt:1796533200200}])[0];
  assert.equal(result.tools[0].startedAt,100);assert.equal(result.tools[0].finishedAt,140);
  assert.equal(result.workspacePath,'D:/fixture');assert.equal(turnActivity(result,false).timingKnown,true);
  const html=renderToStaticMarkup(<AssistantConclusion text={result.reply} hideThinking><div>本轮变更与审查</div></AssistantConclusion>);
  assert.match(html,/assistant-response assistant-conclusion/);assert.match(html,/完整结论/);assert.match(html,/代码示例/);
  assert.ok(html.indexOf('完整结论')<html.indexOf('本轮变更与审查'));assert.doesNotMatch(html,/reasoning-panel/);
  const invalid=applyEvents([], [{type:'turn'},{type:'start',at:'invalid'},{type:'activity',tool:'read_file',startedAt:NaN,finishedAt:-1}])[0];
  assert.equal(invalid.startedAt,undefined);assert.equal(invalid.tools[0].startedAt,undefined);assert.equal(invalid.tools[0].finishedAt,undefined);
});

test('真实IDE事件依次覆盖首字等待、工具后等待、生成正文及唯一article末尾状态', () => {
  let value = applyEvents([], [{ type: 'turn', text: '检查Java项目' }, { type: 'start', at: '2026-12-08T01:00:00Z' }])[0];
  assert.equal(value.phase, 'starting');
  assert.equal(turnActivity(value, true).phase, 'thinking');
  assert.match(turnStatus(turnActivity(value, true))!.label, /等待模型响应/);
  value = applyEvents([value], [{ type: 'activity', stepId: 'read', tool: 'read_file', startedAt: 100 },
    { type: 'tool', stepId: 'read', tool: 'read_file', success: true, finishedAt: 150 }])[0];
  assert.equal(value.phase, 'thinking');
  assert.match(turnStatus(turnActivity(value, true))!.label, /操作已结束，等待模型继续/);
  value = applyEvents([value], [{ type: 'text', text: '# 完整正文\n\n保留代码和结果', mode: 'replace' }])[0];
  assert.equal(value.phase, 'responding');
  assert.match(turnStatus(turnActivity(value, true))!.label, /模型正在回复/);
  const html = renderToStaticMarkup(<AIMessage live tail={<TurnStatus activity={turnActivity(value, true)} />}>
    <TurnProcess turn={value} running />
    <AssistantConclusion text={value.reply}><div>本轮变更与审查</div><button>回复操作</button></AssistantConclusion>
  </AIMessage>);
  assert.equal((html.match(/assistant-turn-tail/g) || []).length, 1);
  assert.equal((html.match(/development-active-node/g) || []).length, 1);
  assert.ok(html.indexOf('assistant-turn-tail') > html.indexOf('回复操作'));
  assert.match(html, /<\/footer><\/article>$/);
});

test('停止中与停止后保留迟到工具证据但不复活动态phase，未知结果和验证失败不默认done', () => {
  const start = applyEvents([], [{ type: 'turn' }, { type: 'activity', tool: 'read_file', stepId: 'one', startedAt: 100 }]);
  const stopping = applyEvents(start, [{ type: 'stopping', status: 'stopping' },
    { type: 'tool', tool: 'read_file', stepId: 'one', success: true, finishedAt: 150 }])[0];
  assert.equal(stopping.phase, 'stopping');
  assert.equal(stopping.tools[0].success, true);
  assert.equal(turnActivity(stopping, true).phase, 'stopping');
  const stopped = applyEvents([stopping], [{ type: 'stopped', cancelled: true },
    { type: 'tool', tool: 'read_file', stepId: 'one', success: true, finishedAt: 200 }])[0];
  assert.equal(stopped.phase, 'stopped');
  assert.equal(turnActivity(stopped, true).ended, true);
  assert.equal(turnStatus(turnActivity(stopped, true), undefined, true)!.live, false, '宿主running迟滞不能重启已结束尾部');
  assert.match(turnStatus(turnActivity(stopped, false))!.label, /本轮已停止/);
  for (const event of [
    { type: 'finished' }, { type: 'result', status: 'unknown', text: '未知结果' },
    { type: 'result', success: true, verification: { status: 'not-run' as const } },
    { type: 'result', success: false, failureKind: 'stop_unconfirmed', message: '停止结果未确认' },
  ]) {
    const result = applyEvents([], [{ type: 'turn' }, event])[0];
    assert.equal(result.phase, 'attention'); assert.equal(turnActivity(result, false).phase, 'attention');
  }
  const failed = applyEvents([], [{ type: 'turn' }, { type: 'result', success: true, verification: { status: 'failed' } }])[0];
  assert.equal(failed.phase, 'error');
  assert.match(turnStatus(turnActivity(failed, false))!.label, /本轮失败/);
  const legacy = turnActivity(turn({ phase: undefined, reply: '' }), false);
  assert.equal(legacy.phase, 'attention');
  assert.match(turnStatus(legacy)!.label, /结果未确认/);
});

test('历史稳定身份不依赖数字id或revision，截断与原文来源事实不制造成功状态', () => {
  const history = (sessionId: string, revision: string) => applyEvents([], [{ type: 'history', data: {
    sessionId, revision, before: null, messages: [
      { role: 'user', text: '真实原文任务', sourceIndex: 10, messageId: 'request-one', turnStart: 10, turnEnd: 13 },
      { role: 'thinking', text: '保留摘要', sourceIndex: 11, truncated: true, sourceId: 'source-one', sourceDigest: 'digest-one', sourceRecoverable: true, turnStart: 10, turnEnd: 13 },
      { role: 'assistant', text: '停止前完整回复', sourceIndex: 12, messageId: 'reply-one', phase: 'stopped', turnStart: 10, turnEnd: 13 },
    ],
  } }])[0];
  const first = history('session:A', 'revision:one'), reloaded = history('session:A', 'revision:two');
  assert.ok(first.identity); assert.equal(first.identity, reloaded.identity);
  assert.notEqual(first.identity, history('session:B', 'revision:one').identity);
  assert.equal(first.phase, 'stopped'); assert.equal(first.truncated, true);
  assert.equal(first.historySources?.length, 3);
  assert.deepEqual(first.historySources?.find(source => source.sourceIndex === 11), {
    sourceIndex: 11, messageId: undefined, role: 'thinking', sourceId: 'source-one', sourceDigest: 'digest-one', sourceRecoverable: true, truncated: true,
  });
  const trace = turnActivity(first, false);
  const html = renderToStaticMarkup(<AIMessage tail={<TurnStatus activity={trace} result={{ t: 'agent', text: first.reply }} />}>
    <TurnProcess turn={first} running={false} /><AssistantConclusion text={first.reply} />
  </AIMessage>);
  assert.match(html, /data-open="false"/);
  assert.match(turnStatus(trace)!.label, /本轮已停止/);
  assert.match(html, /本轮已中断/);
  assert.match(html, /停止前完整回复/);
  assert.doesNotMatch(html, /assistant-turn-tail/);
  assert.match(html, /<\/div><\/article>$/);
});
