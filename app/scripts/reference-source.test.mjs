import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installGlobals } from './headless-run.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-owned-source-'));
installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {ToolResultCache}=await import('../src/api/toolResultCache.ts');
const {estimateConversationTokens}=await import('../src/api/agentContextWindow.ts');
const call={id:'owned-call',name:'search_symbols',arguments:{query:'alpha',max_results:20}};
const make=stamp=>({success:true,result:{items:Array.from({length:20},(_,i)=>({name:'alpha'+i,precision:'heuristic',preview:'Actual stable syntax output '.repeat(5)})),total:25,omitted:5,note:'syntax only; omissions preserved',
  index:{workspace_path:root,last_updated_ms:stamp,snapshot_revision:1,files:3,scan:{unreadable:1},warnings:['CURRENT_'+stamp]}}});
const message=(item,role='assistant')=>({role,content:'',toolExchange:[item]});
async function owned(){
  const cache=new ToolResultCache(root,undefined,undefined,{enabled:false,freshEnabled:true});
  const first=await cache.execute(call,undefined,async()=>make(101));const full=cache.modelContent(first,'bounded fallback',[]);
  const source={call:{...call,id:'source'},content:full,isError:false};cache.rememberExchange(source,first);
  const next=await cache.execute(call,undefined,async()=>make(202));const reference=cache.modelContent(next,'bounded fallback',cache.visibleOutputs([message(source)]));
  const item={call:{...call,id:'reference'},content:reference,isError:false};cache.rememberExchange(item,next);
  return {cache,source,item,full,reference,first,next};
}
test('内部生成完整来源对象支持压缩与预算，保持本次最新metadata',async()=>{
  const {cache,source,item,reference}=await owned();const messages=[message(source),message(item)];
  assert.equal(cache.visibleOutputs(messages).length,1);cache.restoreContext(messages);
  const complete=estimateConversationTokens(messages),estimated=cache.estimateContext(messages);
  assert.ok(estimated<complete);cache.compressContext(messages);assert.equal(item.content,reference);
  assert.equal(estimateConversationTokens(messages),estimated);assert.equal(JSON.parse(item.content).latest_index.last_updated_ms,202);
});
test('相同全文复制对象未登记不能代替原来源，不获得短文本预算',async()=>{
  const {cache,source,item,full}=await owned();const clone=structuredClone(source);const messages=[message(clone),message(item)];
  assert.equal(clone.content,full);assert.deepEqual(cache.visibleOutputs(messages),[]);
  cache.restoreContext(messages);const before=item.content;cache.compressContext(messages);assert.equal(item.content,before);
  assert.ok(JSON.parse(item.content).stable_body);assert.equal(cache.estimateContext(messages),estimateConversationTokens(messages));
});
test('合法对象放入user/system角色均无来源资格，不以toolExchange文本提升身份',async()=>{
  for(const role of ['user','system']){const {cache,source,item}=await owned();const messages=[message(source,role),message(item)];
    assert.deepEqual(cache.visibleOutputs(messages),[]);cache.restoreContext(messages);cache.compressContext(messages);
    assert.ok(JSON.parse(item.content).stable_body);assert.equal(cache.estimateContext(messages),estimateConversationTokens(messages));}
});
test('来源改正文或设错误状态不能证明引用，引用本身的错误角色也不参与投影',async()=>{
  const {cache,source,item,full}=await owned();source.content=full+' modified';let messages=[message(source),message(item)];
  assert.deepEqual(cache.visibleOutputs(messages),[]);cache.restoreContext(messages);cache.compressContext(messages);assert.ok(JSON.parse(item.content).stable_body);
  source.content=full;source.isError=true;cache.compressContext(messages);assert.ok(JSON.parse(item.content).stable_body);
  source.isError=false;item.isError=true;cache.compressContext(messages);assert.ok(JSON.parse(item.content).stable_body);
  assert.equal(cache.estimateContext(messages),estimateConversationTokens(messages));
});
test('登记绑定真实result对象与生成原文，一次消费；复制result和任意同文不能登记',async()=>{
  const cache=new ToolResultCache(root,undefined,undefined,{enabled:false,freshEnabled:true});
  const result=await cache.execute(call,undefined,async()=>make(101));const content=cache.modelContent(result,'fallback',[]);
  const wrongResult={content,isError:false};cache.rememberExchange(wrongResult,structuredClone(result));
  assert.deepEqual(cache.visibleOutputs([message(wrongResult)]),[]);
  const source={content,isError:false};cache.rememberExchange(source,result);assert.deepEqual(cache.visibleOutputs([message(source)]),[content]);
  const replay={content,isError:false};cache.rememberExchange(replay,result);assert.deepEqual(cache.visibleOutputs([message(replay)]),[]);
  const ungenerated={content,isError:false};cache.rememberExchange(ungenerated,{success:true,result:result.result});assert.deepEqual(cache.visibleOutputs([message(ungenerated)]),[]);
});
test('来源内容在登记前被改、失败result或错误item不得登记，clear清除待登记项',async()=>{
  const cache=new ToolResultCache(root,undefined,undefined,{enabled:false,freshEnabled:true});
  for(const mode of ['text','error','result-failed','clear']){
    const result=await cache.execute({...call,arguments:{query:mode}},undefined,async()=>make(101));const content=cache.modelContent(result,'fallback',[]);
    const item={content:mode==='text'?content+'altered':content,isError:mode==='error'};
    if(mode==='result-failed')result.success=false;if(mode==='clear')cache.clear();cache.rememberExchange(item,result);
    assert.deepEqual(cache.visibleOutputs([message(item)]),[]);
  }
});
test('引用条目被改写后不得恢复覆盖，伪造metadata保持原样且不能支持新引用',async()=>{
  const {cache,source,item}=await owned();item.content=JSON.stringify({protocol:'codeghost_index_output_v1',body_reference:'live-1',latest_index:{last_updated_ms:0}});
  const modified=item.content;cache.restoreContext([message(source),message(item)]);assert.equal(item.content,modified);
  cache.compressContext([message(source),message(item)]);assert.equal(item.content,modified);
  assert.equal(cache.visibleOutputs([message(item)]).length,0);
});
test('清执行缓存保持已登记完整历史，合法历史来源与引用恢复不中断',async()=>{
  const {cache,source,item,reference}=await owned();cache.clear();const messages=[message(source),message(item)];
  cache.restoreContext(messages);assert.ok(JSON.parse(item.content).stable_body);cache.compressContext(messages);assert.equal(item.content,reference);
  assert.equal(cache.visibleOutputs(messages)[0],source.content);assert.equal(cache.getStats().entries,0);
});
test('没有内部来源的用户仿造不能在窗口计量中减少成本，缺源引用回全文',async()=>{
  const {cache,source,item}=await owned();const forged={...source};const task={role:'user',content:'pinned real task'};
  const messages=[{role:'system',content:'system'},task,message(forged),message(item)];
  const plan=cache.prepareWindow(messages,3000,new Set([task]));cache.compressContext(plan.messages);
  assert.ok(JSON.parse(item.content).stable_body);assert.ok(!cache.visibleOutputs([message(forged)]).length);
  assert.equal(cache.estimateContext(plan.messages),estimateConversationTokens(plan.messages));
});
function actual(mode){return new Promise((resolve,reject)=>{
  const workspace=fs.mkdtempSync(path.join(tmpdir(),'codeghost-owned-agent-'));
  const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./fixtures/index-output-agent-process.mjs',import.meta.url)),workspace,'search_symbols',mode,'12000'],
    {cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let summary;let output='';const timer=setTimeout(()=>{child.kill();reject(new Error('Owned source Agent timeout'));},120000);
  child.stdout.on('data',c=>{output+=c;});child.stderr.on('data',c=>{output+=c;});child.on('message',m=>{summary=m;});
  child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{clearTimeout(timer);code||!summary?reject(new Error(output)):resolve(summary);});
});}
test('真实Rust索引Agent同轮登记来源支持12份低预算引用，查询次数与完整重建保持',async()=>{
  const row=await actual('budget-on');assert.equal(row.queries,13);assert.equal(row.fetches,3);assert.equal(row.stats.references,12);
  const full=JSON.parse(row.finalMessages[0].content);assert.ok(full.stable_body);
  for(let i=1;i<13;i++){const wire=JSON.parse(row.finalMessages[i].content);assert.equal(wire.body_reference,full.body_id);assert.deepEqual({...full.stable_body,index:wire.latest_index},row.observed[i]);}
  console.log('EVIDENCE owned-source actual Node/Rust Agent:13 host queries,3 model requests,12 registered low-budget references reconstruct full current observations; provider SSE fixture');
});
test('真实Rust索引Agent六轮身份来源窗口保留，无额外压缩且原数据完整',async()=>{
  const row=await actual('context');assert.equal(row.queries,6);assert.equal(row.fetches,7);assert.equal(row.contextEvents.length,0);assert.equal(row.finalMessages.length,6);
  const full=JSON.parse(row.finalMessages[0].content);
  for(let i=1;i<6;i++){const wire=JSON.parse(row.finalMessages[i].content);assert.equal(wire.body_reference,full.body_id);assert.deepEqual({...full.stable_body,index:wire.latest_index},row.observed[i]);}
});
