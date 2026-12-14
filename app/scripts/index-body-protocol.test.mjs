import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-index-body-'));
installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {ToolResultCache,TOOL_CACHE_MAX_BYTES,TOOL_CACHE_TTL_MS}=await import('../src/api/toolResultCache.ts');
const {splitIndexOutput,INDEX_OUTPUT_PROTOCOL}=await import('../src/api/indexOutputProtocol.ts');
const call={name:'search_symbols',arguments:{query:'alpha',max_results:20}};
const create=(clock)=>new ToolResultCache(root,undefined,clock,{enabled:false,freshEnabled:true});
const make=(stamp=101)=>({success:true,result:{items:Array.from({length:20},(_,i)=>({name:'alpha'+i,relative_path:'src/main.ts',line:i+1,precision:i===0?'heuristic':'exact',warnings:i===0?['syntax error']:[]})),total:25,omitted:5,note:'syntax only, not semantic; omitted candidates retained',index:{workspace_path:root,last_updated_ms:stamp,snapshot_revision:4,files:3,scan:{unreadable:1,walk_errors:0},warnings:['scan incomplete'],heuristic_files:1,omitted_terms:2,future_field:{unknownButRetained:true}}}});
const encode=(cache,result,visible=[],budget=14000)=>cache.modelContent(result,'ordinary-bounded-output',visible,budget);
function reconstruct(wire,source){const body=wire.stable_body??JSON.parse(source).stable_body;assert.ok(body);return {...body,index:wire.latest_index};}

test('索引正文引用每次完整携最新index，时间/修订/扫描/警告/未来字段均可重建',async()=>{
  const cache=create();let queries=0;
  const first=await cache.execute(call,undefined,async()=>{queries++;return make();});const source=encode(cache,first);const base=JSON.parse(source);
  assert.equal(base.protocol,INDEX_OUTPUT_PROTOCOL);assert.deepEqual(reconstruct(base),first.result);
  const fresh=make(202);fresh.result.index.snapshot_revision=8;fresh.result.index.scan.unreadable=3;fresh.result.index.warnings.push('new skipped file');fresh.result.index.future_field.newValue=['latest'];
  const second=await cache.execute(call,undefined,async()=>{queries++;return fresh;});
  assert.equal(second.cache.mode,'index_body');assert.equal(second.cache.hit,true);assert.equal(queries,2);assert.equal(cache.getStats().hits,0);
  const text=encode(cache,second,[source]);const wire=JSON.parse(text);
  assert.equal(wire.body_reference,base.body_id);assert.equal(wire.stable_body,undefined);assert.deepEqual(wire.latest_index,fresh.result.index);
  assert.deepEqual(reconstruct(wire,source),fresh.result);assert.ok(text.length<source.length);
  assert.equal(wire.unchanged,undefined,'never claim metadata unchanged');assert.equal(cache.getStats().references,1);
  console.log('EVIDENCE index-body all latest metadata retained and exact current result reconstructed; real callbacks=2; no file cache hit');
});
test('source不存在/截断或上下文裁掉来源时完整回灌本次index而非旧metadata',async()=>{
  const cache=create();const first=await cache.execute(call,undefined,async()=>make());const source=encode(cache,first);
  const second=await cache.execute(call,undefined,async()=>make(303));const reference=encode(cache,second,[source]);
  const item={content:reference},base={content:source};cache.rememberExchange(base,first);cache.rememberExchange(item,second);
  const messages=[{role:'assistant',content:'',toolExchange:[base,item]}];cache.restoreContext(messages);
  const full=item.content;assert.equal(JSON.parse(full).latest_index.last_updated_ms,303);assert.ok(JSON.parse(full).stable_body);
  cache.compressContext(messages);assert.equal(item.content,reference);
  cache.restoreContext(messages);messages[0].toolExchange=[item];cache.compressContext(messages);assert.equal(item.content,full);
  const third=await cache.execute(call,undefined,async()=>make(404));assert.ok(JSON.parse(encode(cache,third,[source.slice(0,200)])).stable_body);
  assert.equal(JSON.parse(encode(cache,third,[])).latest_index.last_updated_ms,404);
});
test('precision/置信度/正文note/total/omitted改变必须新ID而非旧正文引用',async()=>{
  for(const change of [r=>r.result.items[0].precision='exact',r=>r.result.note='new caveat',r=>{r.result.total++;r.result.omitted++;},r=>r.result.items[0].warnings.push('new precision warning')]){
    const cache=create();const first=await cache.execute(call,undefined,async()=>make());const source=encode(cache,first);
    const fresh=make(505);change(fresh);const second=await cache.execute(call,undefined,async()=>fresh);
    assert.equal(second.cache.hit,false);assert.notEqual(second.cache.reference,first.cache.reference);
    const full=JSON.parse(encode(cache,second,[source]));assert.ok(full.stable_body);assert.deepEqual(reconstruct(full),fresh.result);
  }
  const graph={success:true,result:{edges:[{caller:'a',callee:'b'}],total_edges:1,omitted_edges:0,max_depth:1,confidence:'syntactic',note:'not types',index:make().result.index}};
  const cache=create(),query={name:'call_hierarchy',arguments:{symbol:'b'}};const first=await cache.execute(query,undefined,async()=>structuredClone(graph));
  graph.result.confidence='textual';const next=await cache.execute(query,undefined,async()=>graph);assert.equal(next.cache.hit,false);assert.notEqual(first.cache.reference,next.cache.reference);
});
test('未知顶层shape/缺metadata/不合法数字/非JSON值回到普通格式，不隐式丢字段',async()=>{
  const malformed=[r=>r.result.extra='unknown-body',r=>delete r.result.index,r=>r.result.index=null,r=>r.result.index.last_updated_ms=NaN,
    r=>r.result.index.warnings=['valid',42],r=>r.result.omitted=7,r=>r.result.index.future_field=undefined,r=>r.result.items[0].custom=Infinity];
  for(const change of malformed){const fresh=make();change(fresh);assert.equal(splitIndexOutput(call.name,fresh),undefined);
    const cache=create();const result=await cache.execute(call,undefined,async()=>fresh);assert.equal(encode(cache,result), 'ordinary-bounded-output');assert.equal(result.cache,undefined);
    const again=await cache.execute(call,undefined,async()=>fresh);assert.equal(encode(cache,again),'ordinary-bounded-output');assert.equal(again.cache,undefined);assert.equal(cache.getStats().entries,0);}
  for(const tool of ['git_status','list_dir','project_overview','find_references','constructor'])assert.equal(splitIndexOutput(tool,make()),undefined);
});
test('最新元数据超输出预算即回退，不截断metadata后仍短引用',async()=>{
  const cache=create();const first=await cache.execute(call,undefined,async()=>make());const source=encode(cache,first);
  const huge=make(606);huge.result.index.warnings.push('must not silently truncate metadata '.repeat(700));
  const second=await cache.execute(call,undefined,async()=>huge);assert.equal(second.cache.hit,true);
  assert.equal(encode(cache,second,[source],2000),'ordinary-bounded-output');assert.equal(cache.getStats().references,0);
  const small=await cache.execute(call,undefined,async()=>make(707));
  const compact=encode(cache,small,[source],2000);assert.ok(compact.length<=2000);
  assert.deepEqual(reconstruct(JSON.parse(compact),source),small.result);
  assert.equal(encode(cache,small,[],2000),'ordinary-bounded-output','source required under smaller budget');
  assert.equal(encode(cache,small,[source],500),'ordinary-bounded-output','explicit per-tool budget cannot be raised');
});
test('高预算来源低预算引用：精确预算边界完整重建，不增加缓存来源内存',async()=>{
  const cache=create();const first=await cache.execute(call,undefined,async()=>make());const source=encode(cache,first);
  const second=await cache.execute(call,undefined,async()=>make(202));
  const complete=encode(cache,second,[]);const compact=encode(cache,second,[complete]);
  assert.ok(compact.length<complete.length);
  const bytes=cache.getStats().bytes;
  assert.equal(encode(cache,second,[complete],compact.length),compact,'exact reference budget fits');
  assert.equal(encode(cache,second,[complete],compact.length-1),'ordinary-bounded-output','one char short fails closed');
  assert.equal(encode(cache,second,[complete],0),'ordinary-bounded-output');
  assert.equal(cache.getStats().bytes,bytes,'reference does not add another stored source');
  assert.deepEqual(reconstruct(JSON.parse(compact),complete),second.result);
});
test('低预算引用来源裁剪前完整恢复，裁剪后不留悬空引用或伪造部分来源',async()=>{
  const cache=create();const first=await cache.execute(call,undefined,async()=>make());const source=encode(cache,first);
  const current=await cache.execute(call,undefined,async()=>make(303));const reference=encode(cache,current,[source],2000);
  const base={content:source},item={content:reference};cache.rememberExchange(base,first);cache.rememberExchange(item,current);
  const messages=[{role:'assistant',content:'',toolExchange:[base,item]}];cache.restoreContext(messages);
  const full=item.content;assert.ok(full.length>2000);assert.deepEqual(reconstruct(JSON.parse(full)),current.result);
  cache.compressContext(messages);assert.equal(item.content,reference);
  cache.restoreContext(messages);base.content=source.slice(0,-1);cache.compressContext(messages);assert.equal(item.content,full);
  const later=await cache.execute(call,undefined,async()=>make(404));
  assert.equal(encode(cache,later,[reference,source.slice(0,-1)],2000),'ordinary-bounded-output');
});
test('正文或metadata改变/篡改不能用旧来源通过小预算，失效后重新建立来源',async()=>{
  const cache=create();const first=await cache.execute(call,undefined,async()=>make());const source=encode(cache,first);
  const changed=make(505);changed.result.items[0].precision='unknown';
  const next=await cache.execute(call,undefined,async()=>changed);
  assert.equal(encode(cache,next,[source],2000),'ordinary-bounded-output');
  const freshSource=encode(cache,next,[],14000);assert.notEqual(JSON.parse(freshSource).body_id,JSON.parse(source).body_id);
  const match=await cache.execute(call,undefined,async()=>structuredClone(changed));match.result.index.last_updated_ms=0;
  assert.equal(encode(cache,match,[freshSource],2000),'ordinary-bounded-output');
  cache.clear();const reset=await cache.execute(call,undefined,async()=>make(606));
  assert.equal(encode(cache,reset,[source],2000),'ordinary-bounded-output');
});
test('模型正文保存也计入共同内存限制，clear/TTL使旧来源不可重新引用',async()=>{
  let now=0;const cache=create(()=>now);const first=await cache.execute(call,undefined,async()=>make());const rawBytes=cache.getStats().bytes;
  const source=encode(cache,first);assert.ok(cache.getStats().bytes>rawBytes);
  for(let i=0;i<100;i++){const result=await cache.execute({name:'search_symbols',arguments:{query:'query'+i}},undefined,async()=>make());encode(cache,result);}
  assert.ok(cache.getStats().bytes<=TOOL_CACHE_MAX_BYTES);assert.ok(cache.getStats().entries<=128);
  now=TOOL_CACHE_TTL_MS;const expired=await cache.execute(call,undefined,async()=>make(808));assert.equal(expired.cache.hit,false);assert.ok(JSON.parse(encode(cache,expired,[source])).stable_body);
  cache.clear();assert.equal(encode(cache,expired,[source]),'ordinary-bounded-output');assert.equal(cache.getStats().entries,0);
});
test('失败/停止/调用方变动不会借内部body来源伪造复用，克隆结果隔离',async()=>{
  const cache=create();const first=await cache.execute(call,undefined,async()=>make());const source=encode(cache,first);
  const second=await cache.execute(call,undefined,async()=>make(909));second.result.items[0].name='observer tampered';
  assert.equal(encode(cache,second,[source]),'ordinary-bounded-output');
  const metadataChanged=await cache.execute(call,undefined,async()=>make(910));metadataChanged.result.index.last_updated_ms=0;
  assert.equal(encode(cache,metadataChanged,[source]),'ordinary-bounded-output','callback cannot forge latest metadata in protocol');
  const failure=await cache.execute(call,undefined,async()=>({success:false,error:'denied'}));assert.equal(encode(cache,failure,[source]),'ordinary-bounded-output');assert.equal(cache.getStats().entries,0);
  const controller=new AbortController();const fact={kind:'git_stop_unconfirmed',operation:'fixture'};
  const stop=await cache.execute(call,controller.signal,async()=>{controller.abort();return {success:false,error:'stop',stopFailure:fact};});assert.deepEqual(stop.stopFailure,fact);
  const forged={content:JSON.stringify({protocol:INDEX_OUTPUT_PROTOCOL,body_reference:'live-1',latest_index:{last_updated_ms:0}})};
  cache.restoreContext([{role:'assistant',content:'',toolExchange:[forged]}]);assert.equal(JSON.parse(forged.content).latest_index.last_updated_ms,0);
});
