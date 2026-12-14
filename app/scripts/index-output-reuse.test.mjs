import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installGlobals } from './headless-run.mjs';
import './readonly-query-gap.test.mjs';
import './readonly-query-gap-agent.test.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-index-reuse-unit-'));
installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {ToolResultCache}=await import('../src/api/toolResultCache.ts');
const {executeTool}=await import('../src/api/tools.ts');
const {formatToolResult}=await import('../src/api/toolOutput.ts');
const calls={
  search_symbols:{name:'search_symbols',arguments:{query:'alpha',max_results:20}},
  search_code:{name:'search_code',arguments:{query:'baseAlpha',limit:10,path_prefix:'src'}},
  project_overview:{name:'project_overview',arguments:{max_depth:2}},
  call_hierarchy:{name:'call_hierarchy',arguments:{symbol:'baseAlpha',direction:'incoming',max_depth:1,limit:20}}
};
const cache=()=>new ToolResultCache(root,async()=>{throw new Error('index fresh query must not hash file');},undefined,{enabled:false,freshEnabled:true});
const indexResult=()=>({success:true,result:{items:[{name:'alpha',precision:'heuristic',warnings:['syntax error']}],total:22,omitted:21,index:{workspace_path:root,files:3,last_updated_ms:101,snapshot_revision:4,scan:{unreadable:1},warnings:['scan incomplete']},note:'not semantic; omissions explicit'}});
function fixture(tool,mode='on') {return new Promise((resolve,reject)=>{
  const workspace=fs.mkdtempSync(path.join(tmpdir(),'codeghost-index-agent-'));
  const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./fixtures/index-output-agent-process.mjs',import.meta.url)),workspace,tool,mode],
    {cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let summary;let output='';const timer=setTimeout(()=>{child.kill();reject(new Error('Actual index fixture exceeded 120 seconds'));},120000);
  child.stdout.on('data',c=>{output+=c;});child.stderr.on('data',c=>{output+=c;});child.on('message',m=>{summary=m;});
  child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{clearTimeout(timer);code||!summary?reject(new Error(output)):resolve(summary);});
});}
const resultFor=call=>call.name==='call_hierarchy'?{success:true,result:{edges:[{caller:'alpha',callee:'baseAlpha'}],total_edges:1,omitted_edges:0,max_depth:1,confidence:'syntactic',note:'not semantic',index:indexResult().result.index}}:indexResult();
test('四索引工具严格键稳定、参数顺序不污染调用方，每次执行而不跳查询',async()=>{
  for(const call of Object.values(calls)){
    const store=cache();let executed=0;const run=async()=>{executed++;return resultFor(call);};
    const saved=structuredClone(call);const first=await store.execute(call,undefined,run);
    const reordered={name:call.name,arguments:Object.fromEntries(Object.entries(call.arguments).reverse())};
    const hit=await store.execute(reordered,undefined,run);
    assert.equal(executed,2);assert.equal(first.cache.hit,false);assert.equal(hit.cache.hit,true);assert.equal(hit.cache.mode,call.name==='project_overview'?'fresh_query':'index_body');
    assert.deepEqual(call,saved);assert.equal(store.getStats().freshChecks,2);assert.equal(store.getStats().freshMatches,1);assert.equal(store.getStats().hits,0);
  }
});
test('查询词/返回窗口/路径/深度/方向分别隔离，不将默认与显式混用',async()=>{
  const variants=[
    {...calls.search_symbols,arguments:{query:'beta',max_results:20}},
    {...calls.search_symbols,arguments:{query:'alpha',max_results:21}},
    {...calls.search_code,arguments:{query:'baseAlpha',limit:9,path_prefix:'src'}},
    {...calls.search_code,arguments:{query:'baseAlpha',limit:10,path_prefix:'lib'}},
    {...calls.project_overview,arguments:{max_depth:3}},
    {...calls.call_hierarchy,arguments:{symbol:'baseAlpha',direction:'outgoing',max_depth:1,limit:20}},
    {...calls.call_hierarchy,arguments:{symbol:'baseAlpha',direction:'incoming',max_depth:2,limit:20}},
    {...calls.call_hierarchy,arguments:{symbol:'other',direction:'incoming',max_depth:1,limit:20}}
  ];
  const store=cache();for(const call of Object.values(calls))await store.execute(call,undefined,async()=>resultFor(call));
  for(const call of variants)assert.equal((await store.execute(call,undefined,async()=>resultFor(call))).cache.hit,false);
  assert.equal((await store.execute({name:'project_overview',arguments:{}},undefined,async()=>indexResult())).cache.hit,false);
});
test('未知/原型工具名、错误/越界参数与LSP引用不进入复用，仍由执行器处理',async()=>{
  const bad=[{name:'constructor',arguments:{}},{name:'__proto__',arguments:{}},{name:'find_references',arguments:{symbol:'alpha',path:'src/main.ts',line:1,column:1}},
    {name:'language_definition',arguments:{path:'src/main.ts',line:1}},
    {name:'search_symbols',arguments:{query:''}},{name:'search_symbols',arguments:{query:'alpha',max_results:0}},
    {name:'search_symbols',arguments:{query:'alpha',unknown:1}},{name:'search_code',arguments:{query:'alpha',limit:31}},
    {name:'search_code',arguments:{query:'alpha',path_prefix:42}},{name:'project_overview',arguments:{max_depth:1.5}},
    {name:'call_hierarchy',arguments:{symbol:'alpha',direction:'both'}},{name:'call_hierarchy',arguments:{symbol:'alpha',limit:201}}];
  for(const call of bad){const store=cache();let executed=0;const result=await store.execute(call,undefined,async()=>{executed++;return indexResult();});assert.equal(executed,1);assert.equal(result.cache,undefined);assert.equal(store.getStats().freshChecks,0);}
});
test('正文边界变化触发新记录，最新元数据保留于协议',async()=>{
  const changes=[r=>{r.result.omitted++;r.result.total++;},r=>r.result.items[0].precision='exact',r=>r.result.note='new index boundary'];
  for(const change of changes){const store=cache();const first=await store.execute(calls.search_symbols,undefined,async()=>indexResult());
    const next=indexResult();change(next);const result=await store.execute(calls.search_symbols,undefined,async()=>next);
    assert.equal(result.cache.hit,false);assert.notEqual(result.cache.reference,first.cache.reference);assert.deepEqual(result.result,next.result);assert.equal(store.getStats().freshMatches,0);
  }
});
test('稳定夹具正文保留heuristic/置信度/省略警告，来源不在上下文时全量恢复',async()=>{
  const store=cache();const call=calls.search_symbols;const first=await store.execute(call,undefined,async()=>indexResult());
  first.result.index.warnings.push('explicit fixture long boundary '.repeat(30));
  // Use a new consistent result; the cache must observe the long warning too.
  const result=await store.execute(call,undefined,async()=>structuredClone({success:true,result:first.result}));
  const format=await formatToolResult(result,call,14000);const full=store.modelContent(result,format,[]);
  assert.match(full,/heuristic/);assert.match(full,/omitted/);assert.match(full,/scan incomplete/);
  const hit=await store.execute(call,undefined,async()=>({success:true,result:structuredClone(result.result)}));
  const reference=store.modelContent(hit,format,[full]);assert.match(reference,/body_reference/);
  const item={content:reference};store.rememberExchange(item,hit);const messages=[{role:'assistant',content:'',toolExchange:[item]}];
  store.restoreContext(messages);store.compressContext(messages);assert.equal(item.content,full);
});
test('实际executeTool索引失败/停止与clear都不返回旧成功对象',async()=>{
  const original=window.__TAURI_INTERNALS__.invoke;let count=0;let mode='ok';
  const invoke=async(command,args)=>{if(command==='code_intelligence'){count++;if(mode==='error')throw new Error('explicit query failure');if(mode==='stop'){const {markStopUnconfirmed}=await import('../src/api/executionFailure.ts');throw markStopUnconfirmed(new Error('explicit stop'),{kind:'git_stop_unconfirmed',operation:'index-query',cleanup_timeout_ms:2000,process_exited:false,stdout_eof:false,stderr_eof:false,close_received:false,stream_error:false,kill_error:'injected'});}return indexResult().result;}return original(command,args);};
  window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
  try{const store=cache(),context={workspacePath:root,toolResultCache:store};
    const first=await executeTool(calls.search_symbols,context);assert.equal(first.success,true);mode='error';assert.equal((await executeTool(calls.search_symbols,context)).success,false);assert.equal(store.getStats().entries,0);
    mode='ok';await executeTool(calls.search_symbols,context);mode='stop';const stopped=await executeTool(calls.search_symbols,context);assert.equal(stopped.success,false);assert.equal(stopped.stopFailure.operation,'index-query');assert.equal(store.getStats().entries,0);assert.equal(count,4);
  }finally{window.__TAURI_INTERNALS__.invoke=original;window.__TAURI__.core.invoke=original;}
});
for(const tool of Object.keys(calls)){
  test(`真实Rust索引/${tool}/Node Agent四请求三查询，稳定正文比较且最新元数据完整重建`,async()=>{
    const off=await fixture(tool,'off'),on=await fixture(tool,'on');
    for(const row of [off,on]){assert.equal(row.queries,3);assert.equal(row.probes,0);assert.equal(row.fetches,4);assert.equal(row.events.length,3);assert.ok(row.events.every(e=>e.success));}
    assert.equal(on.stats.freshChecks,3);assert.equal(on.stats.hits,0);assert.equal(on.stats.misses,0);
    const comparable=raw=>typeof raw==='string'?raw:Object.fromEntries(Object.entries(raw).filter(([key])=>key!=='index'));
    let equal=0;for(let i=1;i<on.observed.length;i++){const same=JSON.stringify(comparable(on.observed[i]))===JSON.stringify(comparable(on.observed[i-1]));equal+=Number(same);assert.equal(on.events[i].cache.hit,same);}
    assert.equal(on.stats.freshMatches,equal);
    if(tool!=='project_overview'){
      const sources=new Map();
      for(const [i,message] of on.finalMessages.entries()){
        const wire=JSON.parse(message.content);assert.equal(wire.protocol,'codeghost_index_output_v1');
        if(wire.body_id)sources.set(wire.body_id,wire.stable_body);
        const stable=wire.stable_body??sources.get(wire.body_reference);
        assert.ok(stable);assert.deepEqual({...stable,index:wire.latest_index},on.observed[i]);
        assert.equal(wire.latest_index.last_updated_ms,on.observed[i].index.last_updated_ms);
      }
      assert.equal(equal,2);
    }
    if(tool==='project_overview'){assert.equal(equal,2);assert.ok(on.bodyChars<off.bodyChars/2);assert.ok(on.observed.every(r=>r.includes('推断')&&r.includes('不代表已安装')));}
    else {assert.ok(on.observed.every(r=>Number.isFinite(r.index.last_updated_ms)));assert.ok(on.finalMessages.every(m=>m.content.includes('cache_reference')||m.content.includes('last_updated_ms')));}
    if(tool==='search_symbols')assert.ok(on.observed[0].items.every(item=>typeof item.precision==='string'));
    if(tool==='call_hierarchy')assert.equal(on.observed[0].confidence,'syntactic');
    console.log('EVIDENCE index '+JSON.stringify({tool,off:{queries:off.queries,bodyChars:off.bodyChars},on:{queries:on.queries,bodyChars:on.bodyChars,freshMatches:on.stats.freshMatches},timestamps:on.observed.map(r=>r?.index?.last_updated_ms??null),boundary:'Actual Rust inspect/files/Node Agent; complete metadata retained; SSE usage fixture'}));
    const changed=await fixture(tool,'change');assert.equal(changed.queries,3);assert.equal(changed.events[1].cache.hit,false);
    assert.notDeepEqual(changed.observed[0],changed.observed[1]);assert.notEqual(changed.events[0].cache.reference,changed.events[1].cache.reference);
    if(tool!=='project_overview')assert.equal(changed.observed[1].index.files,changed.observed[0].index.files+1);
  });
}
test('真实Agent单轮建立完整索引来源，下一轮12工具的小预算仍完整引用最新metadata',async()=>{
  const on=await fixture('search_symbols','budget-on');
  assert.equal(on.queries,13);assert.equal(on.probes,0);assert.equal(on.fetches,3);assert.equal(on.events.length,13);
  assert.ok(on.events.every(e=>e.success));assert.equal(on.stats.freshMatches,12);
  assert.equal(on.finalMessages.length,13);const source=JSON.parse(on.finalMessages[0].content);
  assert.equal(source.protocol,'codeghost_index_output_v1');assert.ok(source.stable_body);assert.ok(on.finalMessages[0].content.length>2666);
  let repeatedChars=0;
  for(let i=1;i<13;i++){
    const message=on.finalMessages[i],wire=JSON.parse(message.content);
    assert.equal(wire.body_reference,source.body_id);assert.ok(message.content.length<=2666);
    assert.deepEqual({...source.stable_body,index:wire.latest_index},on.observed[i]);
    repeatedChars+=message.content.length;
  }
  const off=await fixture('search_symbols','budget-off');assert.equal(off.queries,13);assert.equal(off.fetches,3);
  assert.ok(off.finalMessages.slice(1).every(m=>m.content.includes('输出已截断')));
  const baselineChars=off.finalMessages.slice(1).reduce((n,m)=>n+m.content.length,0);
  assert.ok(repeatedChars<baselineChars);
  console.log('EVIDENCE budget '+JSON.stringify({tool:'search_symbols',queries_each:13,model_requests_each:3,per_tool_budget:2666,source_chars:on.finalMessages[0].content.length,baseline_repeated_chars:baselineChars,reference_repeated_chars:repeatedChars,complete_metadata_reconstructed:12,boundary:'Actual Node native Rust inspect/files/Agent; model SSE fixture; baseline may truncate; chars not billing savings'}));
});
test('真实Agent多工具轮前源码新增：旧索引来源不复用，小预算原格式如实截断',async()=>{
  const row=await fixture('search_symbols','budget-change');assert.equal(row.queries,13);assert.equal(row.fetches,3);
  assert.notEqual(row.events[0].cache.reference,row.events[1].cache.reference);
  assert.ok(row.observed[1].index.files>row.observed[0].index.files);
  assert.ok(row.finalMessages.slice(1).every(m=>m.content.includes('输出已截断')));
  assert.ok(row.finalMessages.slice(1).every(m=>!m.content.includes('body_reference')));
});
test('索引Agent撤权明示夹具不填旧值、已标记停止优先取消且无后续查询',async()=>{
  const denied=await fixture('search_symbols','revoke');assert.equal(denied.queries,3);assert.equal(denied.events[1].success,false);assert.equal(denied.events[1].cache,undefined);assert.equal(denied.stats.freshMatches,0);
  const stopped=await fixture('search_symbols','stop');assert.equal(stopped.queries,2);assert.equal(stopped.fetches,2);assert.equal(stopped.terminal.exitCode,6);assert.equal(stopped.terminal.payload.failureKind,'stop_unconfirmed');assert.equal(stopped.terminal.payload.stopFailure.operation,'index-query-fixture');
});
