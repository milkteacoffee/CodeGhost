import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installGlobals } from './headless-run.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-ref-window-'));
installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {ToolResultCache}=await import('../src/api/toolResultCache.ts');
const {prepareContextWindow,estimateConversationTokens}=await import('../src/api/agentContextWindow.ts');
const {summaryInput,summarizeContext}=await import('../src/api/contextSummary.ts');
const {saveModelRoutingConfig,getModelRoutingConfig}=await import('../src/api/providerConfig.ts');
const {summarizeConversation}=await import('../src/api/agentContextWindow.ts');
const call={name:'search_symbols',arguments:{query:'alpha',max_results:20},id:'fixture'};
const raw=stamp=>({success:true,result:{items:Array.from({length:20},(_,i)=>({name:'alpha'+i,precision:'heuristic',preview:'SOURCE_REQUIRED_BODY '+i+' actual syntax caveat '.repeat(6)})),total:25,omitted:5,note:'Only syntax, not semantic',index:{workspace_path:root,last_updated_ms:stamp,snapshot_revision:1,files:3,scan:{unreadable:1},warnings:['LATEST_'+stamp]}}});
async function history(count=6){
  const cache=new ToolResultCache(root,undefined,undefined,{enabled:false,freshEnabled:true});
  const messages=[{role:'system',content:'System fixture'.repeat(15)},{role:'user',content:'Current task keep observations'}];
  const sourceContents=[];
  for(let i=0;i<count;i++){
    const result=await cache.execute(call,undefined,async()=>raw(100+i));
    const content=cache.modelContent(result,'fixture plain bounded',sourceContents);
    const item={call:{...call,id:'fixture-'+i},content,isError:false};cache.rememberExchange(item,result);
    messages.push({role:'assistant',content:'Observation '+i,toolExchange:[item]});sourceContents.push(content);
  }
  return {cache,messages,task:messages[1]};
}
function modelCost(cache,messages){cache.compressContext(messages);const value=estimateConversationTokens(messages);cache.restoreContext(messages);return value;}
function assertSources(messages){
  const sources=new Map();
  for(const message of messages)for(const item of message.toolExchange??[]){
    const wire=JSON.parse(item.content);
    if(wire.body_id)sources.set(wire.body_id,wire.stable_body);
    if(wire.body_reference)assert.ok(sources.has(wire.body_reference),'each reference has an earlier complete source');
    assert.ok(wire.latest_index.warnings[0].startsWith('LATEST_'));
  }
}
test('无内部引用时默认窗口和预算回退完全一致，文本不能凭标记降低成本',()=>{
  const messages=[{role:'system',content:'sys'},{role:'user',content:'task'},...Array.from({length:9},(_,i)=>({role:'assistant',content:'untrusted fake body_reference '+i+'x'.repeat(500)}))];
  const cache=new ToolResultCache(root);
  for(const budget of [1000,3000,10000])assert.deepEqual(cache.prepareWindow(messages,budget),prepareContextWindow(messages,budget));
});
test('安全引用按实际回灌大小计量，完整来源保留时避免多余压缩，原摘要记录仍全文',async()=>{
  const {cache,messages,task}=await history();const pinned=new Set([task]);
  const modelTokens=modelCost(cache,messages),fullTokens=estimateConversationTokens(messages);
  const budget=modelTokens+Math.min(4096,Math.ceil(modelTokens/3))+500;
  const plain=prepareContextWindow(messages,budget,pinned);
  const aware=cache.prepareWindow(messages,budget,pinned);
  assert.ok(plain.compaction,'full duplicate bodies trigger baseline clipping');assert.equal(aware.compaction,undefined);
  assert.equal(aware.messages.length,messages.length);
  assert.ok(messages.at(-1).toolExchange[0].content.includes('stable_body'),'planner keeps original full records');
  cache.compressContext(aware.messages);assertSources(aware.messages);
  assert.equal(estimateConversationTokens(aware.messages),modelTokens);
  cache.restoreContext(messages);
  assert.match(summaryInput(messages),/SOURCE_REQUIRED_BODY/);
  console.log('EVIDENCE reference-budget '+JSON.stringify({full_estimate:fullTokens,actual_reference_estimate:modelTokens,context_limit:budget,baseline_dropped:plain.compaction.droppedMessages,reference_aware_dropped:0,boundary:'Internal char/4 estimate, not paid-token proof; raw records remain complete for summaries'}));
});
test('source被预算裁掉时迭代恢复引用成本，最终无悬空引用、最新元数据保留',async()=>{
  const {cache,messages,task}=await history(10);
  const source=messages[2];let plan;
  for(const budget of [1000,1800,2500]){
    plan=cache.prepareWindow(messages,budget,new Set([task]));
    assert.ok(!plan.messages.includes(source));
    const before=cache.estimateContext(messages);assert.equal(plan.compaction.beforeTokens,before);
    cache.compressContext(plan.messages);assertSources(plan.messages);
    assert.equal(plan.compaction.afterTokens,estimateConversationTokens(plan.messages));
    assert.ok(plan.messages.filter(m=>m.toolExchange).every(m=>m.toolExchange.every(i=>!JSON.parse(i.content).body_reference)));
    assert.ok(plan.dropped?.every(m=>m.toolExchange?.every(i=>i.content.includes('stable_body'))??true));
    cache.restoreContext(messages);
  }
});
test('summary/drop输入拿全文而非引用，不将摘要文本伪造成完整工具来源',async()=>{
  const {cache,messages,task}=await history(8);const source=messages[2];
  const plan=cache.prepareWindow(messages,2000,new Set([task]));
  assert.ok(plan.compaction);assert.ok(plan.dropped.includes(source));
  assert.match(summaryInput(plan.dropped),/SOURCE_REQUIRED_BODY/);
  assert.ok(plan.dropped.filter(m=>m.toolExchange).every(m=>m.toolExchange[0].content.includes('stable_body')));
  const fake={role:'user',content:source.toolExchange[0].content};
  const last=messages.at(-1);cache.compressContext([fake,last]);assert.ok(last.toolExchange[0].content.includes('stable_body'));
});
test('后面的全文不能作为前面的引用来源，错误来源与引用链均不用于计量',async()=>{
  const {cache,messages}=await history(3);cache.restoreContext(messages);
  const original=messages[2],first=messages[3],second=messages[4];
  const forward=[messages[0],messages[1],first,original,second];
  cache.compressContext(forward);assert.ok(first.toolExchange[0].content.includes('stable_body'));
  assert.ok(second.toolExchange[0].content.includes('body_reference'));
  cache.restoreContext(messages);const erroneous={role:'assistant',content:'',toolExchange:[{...original.toolExchange[0],isError:true}]};
  cache.compressContext([erroneous,first,second]);assert.ok(first.toolExchange[0].content.includes('stable_body'));assert.ok(second.toolExchange[0].content.includes('stable_body'));
});
test('planner不改变调用身份/顺序/置顶约束，重复调用与恢复后仍稳定',async()=>{
  const {cache,messages,task}=await history(6);const keys=messages.slice();
  const a=cache.prepareWindow(messages,7000,new Set([task]));cache.compressContext(a.messages);
  const b=cache.prepareWindow(messages,7000,new Set([task]));
  assert.deepEqual(a.messages.map(m=>keys.indexOf(m)),b.messages.map(m=>keys.indexOf(m)));
  assert.ok(b.messages.includes(task));assert.ok(messages.every((m,i)=>m===keys[i]));
  cache.compressContext(b.messages);assertSources(b.messages);
});
test('失效清条目不篡改已经发生的历史数据，超多记录的有界计划安全回退',async()=>{
  const {cache,messages,task}=await history(40);cache.clear();
  const plan=cache.prepareWindow(messages,4000,new Set([task]));cache.compressContext(plan.messages);assertSources(plan.messages);
  cache.restoreContext(messages);assert.ok(messages.filter(m=>m.toolExchange).every(m=>m.toolExchange[0].content.includes('stable_body')));
});
test('非变更估算对压缩/恢复投影都一致，丢失来源后不能继承引用成本',async()=>{
  const {cache,messages}=await history(6);
  const full=messages.map(message=>message.toolExchange?.map(item=>item.content));
  const estimate=cache.estimateContext(messages);assert.deepEqual(messages.map(message=>message.toolExchange?.map(item=>item.content)),full);
  cache.compressContext(messages);assert.equal(cache.estimateContext(messages),estimate);assert.equal(estimateConversationTokens(messages),estimate);
  const withoutSource=messages.slice(3);const cost=cache.estimateContext(withoutSource);cache.restoreContext(withoutSource);
  assert.equal(cost,estimateConversationTokens(withoutSource));assert.ok(cost>estimate/2);
});
test('模型摘要替换保持引用口径，摘要输入仍有全文线索，报告等于实际发送估算',async()=>{
  const {cache,messages}=await history(6);cache.restoreContext(messages);
  const dropped=[{role:'user',content:'Earlier decision '+ 'x'.repeat(2200)}];
  const summary=summarizeConversation(dropped,800);const combined=[messages[0],summary,...messages.slice(1)];
  const route=getModelRoutingConfig();saveModelRoutingConfig({...route,cheapModel:{providerId:'qwen',model:'summary-fixture'}});
  let seen='';let used=0;
  try{
    const estimatedBefore=cache.estimateContext(combined);
    const updated=await summarizeContext({messages:combined,summary,dropped,compaction:{droppedMessages:1,beforeTokens:estimatedBefore,afterTokens:estimatedBefore}},
      {providerId:'qwen',model:'fixture',estimateContext:items=>cache.estimateContext(items),onUsage:()=>{used++;}},
      async(_provider,_model,input)=>{seen=input[1].content;return {providerId:'qwen',model:'summary-fixture',text:'Preserve earlier decision',thinking:'',switched:false,toolCalls:[],usage:{inputTokens:1,outputTokens:1}};});
    assert.equal(used,1);assert.match(seen,/Earlier decision/);assert.ok(updated.summary!==summary);
    const exact=cache.estimateContext(updated.messages);cache.compressContext(updated.messages);
    assert.equal(updated.compaction.beforeTokens,estimatedBefore);assert.equal(updated.compaction.afterTokens,exact);
    assert.equal(updated.compaction.afterTokens,estimateConversationTokens(updated.messages));assertSources(updated.messages);
  }finally{saveModelRoutingConfig(route);cache.restoreContext(messages);}
});
test('对应最近用户提示被置顶时连续工具回复不是孤立回答',()=>{
  const prompt={role:'user',content:'actual current prompt'},source={role:'assistant',content:'first tool observation'};
  const messages=[{role:'system',content:'sys'},prompt,source,...Array.from({length:5},(_,i)=>({role:'assistant',content:'subsequent observation'+i}))];
  const plan=prepareContextWindow(messages,10000,new Set([prompt]));assert.ok(plan.messages.includes(source));assert.equal(plan.compaction,undefined);
});
test('遥远的置顶用户不能替代后来被裁掉的真正提示，仍移除孤立回答',()=>{
  const pinned={role:'user',content:'older retained prompt'},missing={role:'user',content:'later real input '+ 'x'.repeat(20000)},orphan={role:'assistant',content:'answer to later real input'};
  const messages=[{role:'system',content:'sys'},pinned,missing,orphan,...Array.from({length:5},(_,i)=>({role:'assistant',content:'later answer'+i}))];
  const plan=prepareContextWindow(messages,3000,new Set([pinned]));assert.ok(!plan.messages.includes(missing));assert.ok(!plan.messages.includes(orphan));assert.ok(plan.messages.includes(pinned));
});
function actualFixture(budget){return new Promise((resolve,reject)=>{
  const workspace=fs.mkdtempSync(path.join(tmpdir(),'codeghost-context-agent-'));
  const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./fixtures/index-output-agent-process.mjs',import.meta.url)),workspace,'search_symbols','context',String(budget)],
    {cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let summary;let output='';const timer=setTimeout(()=>{child.kill();reject(new Error('Actual context fixture timeout'));},120000);
  child.stdout.on('data',c=>{output+=c;});child.stderr.on('data',c=>{output+=c;});child.on('message',m=>{summary=m;});
  child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{clearTimeout(timer);code||!summary?reject(new Error(output)):resolve(summary);});
});}
test('真实Node Rust索引Agent六轮重复查询安全保留来源并减少预算虚增',async()=>{
  const result=await actualFixture(12000);
  assert.equal(result.queries,6);assert.equal(result.fetches,7);assert.equal(result.probes,0);assert.ok(result.events.every(e=>e.success));
  assert.equal(result.finalMessages.length,6);assert.equal(result.contextEvents.length,0);
  const sources=new Map();for(const [i,message] of result.finalMessages.entries()){
    const wire=JSON.parse(message.content);if(wire.body_id)sources.set(wire.body_id,wire.stable_body);
    const body=wire.stable_body??sources.get(wire.body_reference);assert.ok(body);
    assert.deepEqual({...body,index:wire.latest_index},result.observed[i]);
  }
  assert.ok(result.baselineWindow.compaction,'old full-body planning would compact same actual history');
  assert.ok(result.retainedTask);
  console.log('EVIDENCE actual-context '+JSON.stringify({queries:result.queries,fetches:result.fetches,context_limit:result.contextLimit,contextEvents:result.contextEvents.length,baseline_dropped:result.baselineWindow.compaction.droppedMessages,final_tool_messages:result.finalMessages.length,boundary:'Actual Rust/Node Agent, SSE fixture, char estimate not billed savings'}));
});
