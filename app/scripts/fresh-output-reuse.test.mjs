import '../src/__tests__/ssr-css-loader.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { installGlobals } from './headless-run.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-fresh-output-'));
installGlobals(root,true);window.__CODEGHOST_TEST__=true;globalThis.React=React;
const {ToolResultCache,TOOL_CACHE_TTL_MS,TOOL_CACHE_MAX_BYTES}=await import('../src/api/toolResultCache.ts');
const {getAgentSettings,saveAgentSettings}=await import('../src/api/agentSettings.ts');
const {FileReadCacheSettings,cacheRunSummary}=await import('../src/components/FileReadCacheSettings.tsx');
const {createToolCacheRunStore}=await import('../src/api/toolCacheRuns.ts');
const call={name:'git_status',arguments:{repo_path:'.'}};
const dir={name:'list_dir',arguments:{path:'.'}};
const create=(extra={})=>new ToolResultCache(root,async()=>{throw new Error('fresh queries must not probe file');},undefined,{enabled:false,freshEnabled:true,...extra});
const body={success:true,result:{branch:'main',files:[{path:'src/real.ts',status:'modified'}]}};
const copy=()=>structuredClone(body);
function fixture(tool,mode){return new Promise((resolve,reject)=>{
  const workspace=fs.mkdtempSync(path.join(tmpdir(),'codeghost-fresh-agent-'));
  const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./fixtures/fresh-output-agent-process.mjs',import.meta.url)),workspace,tool,mode],
    {cwd:fileURLToPath(new URL('..',import.meta.url)),windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let summary;let output='';const timer=setTimeout(()=>{child.kill();reject(new Error('Agent fixture timeout'));},90000);
  child.stdout.on('data',c=>{output+=c;});child.stderr.on('data',c=>{output+=c;});child.on('message',m=>{summary=m;});
  child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{clearTimeout(timer);code||!summary?reject(new Error(output)):resolve(summary);});
});}
test('实时匹配每次执行实际callback，返回的是本次对象，不增加文件缓存命中/未命中',async()=>{
  const cache=create();let calls=0;const run=async()=>{calls++;return copy();};
  const first=await cache.execute(call,undefined,run);const second=await cache.execute(call,undefined,run);
  assert.equal(calls,2);assert.equal(first.cache.hit,false);assert.equal(second.cache.hit,true);assert.equal(second.cache.mode,'fresh_query');
  assert.equal(cache.getStats().freshChecks,2);assert.equal(cache.getStats().freshMatches,1);assert.equal(cache.getStats().hits,0);assert.equal(cache.getStats().misses,0);
  second.result.files[0].path='observer-mutated';assert.equal((await cache.execute(call,undefined,run)).result.files[0].path,'src/real.ts');
});
test('结构/顺序/正文变化、失败、抛错和clear必须移除旧结果，停止事实优先取消',async()=>{
  const cache=create();const first=await cache.execute(call,undefined,async()=>copy());
  const changed=await cache.execute(call,undefined,async()=>({success:true,result:{...body.result,branch:'feature'}}));
  assert.notEqual(changed.cache.reference,first.cache.reference);assert.equal(changed.cache.hit,false);
  const fail=await cache.execute(call,undefined,async()=>({success:false,error:'revoked'}));assert.equal(fail.cache,undefined);assert.equal(cache.getStats().entries,0);
  await cache.execute(call,undefined,async()=>copy());await assert.rejects(cache.execute(call,undefined,async()=>{throw new Error('query failed');}));assert.equal(cache.getStats().entries,0);
  await cache.execute(call,undefined,async()=>copy());cache.clear();assert.equal((await cache.execute(call,undefined,async()=>copy())).cache.hit,false);
  const controller=new AbortController();const fact={kind:'git_stop_unconfirmed',operation:'status'};
  const stop=await cache.execute(call,controller.signal,async()=>{controller.abort();return {success:false,error:'stop',stopFailure:fact};});assert.deepEqual(stop.stopFailure,fact);assert.equal(cache.getStats().entries,0);
});
test('git_diff每次执行真实差异查询，只有完整结果相同才复用回灌正文',async()=>{
  const cache=create();let calls=0;
  const diff={name:'git_diff',arguments:{repo_path:'.',file_path:'src/real.ts',staged:false}};
  const original='diff --git a/src/real.ts b/src/real.ts\n'+('完整原始差异行\n'.repeat(80));
  const run=async(query=diff,output=original)=>cache.execute(query,undefined,async()=>{calls++;return {success:true,data:output};});
  const first=await run();const firstBody=cache.modelContent(first,original,[]);assert.equal(first.cache.hit,false);
  const repeated=await run();const reference=cache.modelContent(repeated,original,[firstBody]);
  assert.equal(calls,2);assert.equal(repeated.cache.hit,true);assert.equal(repeated.cache.mode,'fresh_query');
  const citation=JSON.parse(reference);
  assert.equal(citation.cache_reference,first.cache.reference);assert.equal(citation.unchanged,true);assert.equal(citation.mode,'fresh_query');
  assert.match(citation.note,/已真实执行只读查询/);assert.ok(reference.length<firstBody.length);
  const changed=await run(diff,original+'新增差异');
  assert.equal(changed.cache.hit,false);assert.notEqual(changed.cache.reference,first.cache.reference);
  const changedBody=cache.modelContent(changed,original+'新增差异',[firstBody]);
  assert.match(changedBody,/新增差异/);assert.doesNotMatch(changedBody,/cache_reference/);
  for(const selected of [
    {name:'git_diff',arguments:{repo_path:'other-repo',file_path:'src/real.ts',staged:false}},
    {name:'git_diff',arguments:{repo_path:'.',file_path:'src/other.ts',staged:false}},
    {name:'git_diff',arguments:{repo_path:'.',file_path:'src/real.ts',staged:true}},
  ])assert.equal((await run(selected)).cache.hit,false,'仓库、文件和暂存区选择不得共用结果身份');
  assert.equal(calls,6);
});
test('git_diff失败、异常和停止事实不保留旧成功结果',async()=>{
  const cache=create();const diff={name:'git_diff',arguments:{repo_path:'.'}};
  await cache.execute(diff,undefined,async()=>({success:true,data:'previous diff'}));
  const failure=await cache.execute(diff,undefined,async()=>({success:false,error:'revoked'}));
  assert.equal(failure.cache,undefined);assert.equal(cache.getStats().entries,0);
  await cache.execute(diff,undefined,async()=>({success:true,data:'previous diff'}));
  await assert.rejects(cache.execute(diff,undefined,async()=>{throw new Error('query failed');}));assert.equal(cache.getStats().entries,0);
  const stopFact={kind:'git_stop_unconfirmed',operation:'diff'};
  const stopped=await cache.execute(diff,undefined,async()=>({success:false,error:'stop',stopFailure:stopFact}));
  assert.deepEqual(stopped.stopFailure,stopFact);assert.equal(stopped.cache,undefined);assert.equal(cache.getStats().entries,0);
});
test('git_list_files按仓库与limit隔离，只对相同完整清单生成实时引用',async()=>{
  const cache=create();let calls=0;
  const query={name:'git_list_files',arguments:{repo_path:'.',limit:20}};
  const output={success:true,data:['src/main.ts','README.md',...Array.from({length:30},(_,index)=>`src/generated-${index}.ts`)],file_list_summary:{limit:20,total_count:32,returned_count:32,omitted_count:0,excluded_count:0,truncated:false}};
  const formatted=JSON.stringify(output);
  const run=async(args=query.arguments,result=output)=>cache.execute({name:'git_list_files',arguments:args},undefined,async()=>{calls++;return structuredClone(result);});
  const first=await run();const full=cache.modelContent(first,formatted,[]);
  const repeated=await run();const reference=cache.modelContent(repeated,formatted,[full]);
  assert.equal(calls,2);assert.equal(repeated.cache.hit,true);assert.equal(repeated.cache.mode,'fresh_query');
  assert.equal(JSON.parse(reference).cache_reference,first.cache.reference);assert.match(reference,/真实执行只读查询/);
  assert.equal((await run({repo_path:'packages/app',limit:20})).cache.hit,false);
  assert.equal((await run({repo_path:'.',limit:50})).cache.hit,false);
  const changed={...output,data:[...output.data,'new.ts'],file_list_summary:{...output.file_list_summary,total_count:33,returned_count:33}};
  const changedResult=await run(query.arguments,changed);
  assert.equal(changedResult.cache.hit,false);assert.notEqual(changedResult.cache.reference,first.cache.reference);
  const changedBody=cache.modelContent(changedResult,JSON.stringify(changed),[full]);
  assert.match(changedBody,/new.ts/);assert.doesNotMatch(changedBody,/cache_reference/);
  assert.equal(calls,5);
});
test('git_list_files错误参数和失败不会进入或保留实时引用',async()=>{
  for(const args of [{limit:0},{limit:20001},{limit:1.5},{repo_path:7},{repo_path:'  '},{unknown:true}]){
    const cache=create();const result=await cache.execute({name:'git_list_files',arguments:args},undefined,async()=>({success:true,data:[]}));
    assert.equal(result.cache,undefined);assert.equal(cache.getStats().freshChecks,0);
  }
  const cache=create();const query={name:'git_list_files',arguments:{repo_path:'.',limit:20}};
  await cache.execute(query,undefined,async()=>({success:true,data:['old']}));
  const failed=await cache.execute(query,undefined,async()=>({success:false,error:'git failed'}));
  assert.equal(failed.cache,undefined);assert.equal(cache.getStats().entries,0);
});
test('严格白名单/参数/工作区/开关反证，file开关关闭不影响独立fresh开关',async()=>{
  for(const query of [
    {name:'git_diff',arguments:{repo_path:7}}, {name:'git_diff',arguments:{repo_path:'   '}},
    {name:'git_diff',arguments:{file_path:''}},{name:'git_diff',arguments:{staged:'false'}},
    {name:'git_diff',arguments:{repo_path:'.',unknown:1}},
    {...call,arguments:{repo_path:'.',unknown:1}},{...dir,arguments:{path:42}},
  ]){
    const cache=create();const result=await cache.execute(query,undefined,async()=>copy());assert.equal(result.cache,undefined);assert.equal(cache.getStats().freshChecks,0);
  }
  const off=create({freshEnabled:false});assert.equal((await off.execute(call,undefined,async()=>copy())).cache,undefined);
  const cache=new ToolResultCache('',undefined,undefined,{freshEnabled:true});assert.equal((await cache.execute(call,undefined,async()=>copy())).cache,undefined);
  let started=0;await assert.rejects(create().execute(call,AbortSignal.abort(),async()=>{started++;return copy();}));assert.equal(started,0);
});
test('TTL只限制正文保存而不代替实时查询，晚到结果不保存，超限/共用预算有界',async()=>{
  let time=0;const cache=new ToolResultCache(root,undefined,()=>time,{enabled:false,freshEnabled:true});
  await cache.execute(call,undefined,async()=>copy());time=TOOL_CACHE_TTL_MS;assert.equal((await cache.execute(call,undefined,async()=>copy())).cache.hit,false);
  let release;const late=cache.execute(dir,undefined,async()=>new Promise(r=>{release=r;}));cache.clear();release(copy());await late;assert.equal(cache.getStats().entries,0);
  for(let i=0;i<100;i++)await cache.execute({name:'list_dir',arguments:{path:'dir'+i}},undefined,async()=>({success:true,result:'x'.repeat(60000)}));
  assert.ok(cache.getStats().bytes<=TOOL_CACHE_MAX_BYTES);assert.ok(cache.getStats().entries<=128);
  const huge=await cache.execute(call,undefined,async()=>({success:true,result:'x'.repeat(1048576)}));assert.equal(huge.cache,undefined);
});
test('实时引用文字不声称文件hash，来源裁剪后还原，内部映射不能由正文伪造',async()=>{
  const cache=create();const first=await cache.execute(dir,undefined,async()=>copy());const formatted='完整目录返回'.repeat(400);
  const full=cache.modelContent(first,formatted,[]);const hit=await cache.execute(dir,undefined,async()=>copy());
  const reference=cache.modelContent(hit,formatted,[full]);assert.match(reference,/fresh_query/);assert.match(reference,/真实执行只读查询/);assert.doesNotMatch(reference,/文件内容指纹/);
  const source={content:full},item={content:reference};cache.rememberExchange(source,first);cache.rememberExchange(item,hit);const messages=[{role:'assistant',content:'',toolExchange:[source,item]}];
  cache.restoreContext(messages);assert.equal(item.content,full);cache.compressContext(messages);assert.equal(item.content,reference);
  cache.restoreContext(messages);messages[0].toolExchange=[item];cache.compressContext(messages);assert.equal(item.content,full);
});
test('新设置独立规范化与只读统计口径/开关界面',()=>{
  saveAgentSettings({...getAgentSettings(),fileReadCacheEnabled:false,readOnlyOutputReuseEnabled:true});assert.equal(getAgentSettings().fileReadCacheEnabled,false);assert.equal(getAgentSettings().readOnlyOutputReuseEnabled,true);
  saveAgentSettings({...getAgentSettings(),readOnlyOutputReuseEnabled:false});assert.equal(getAgentSettings().readOnlyOutputReuseEnabled,false);
  const store=createToolCacheRunStore();const run=store.begin(false,true);run.finish({hits:0,misses:0,invalidations:0,entries:1,bytes:100,references:2,avoidedChars:1000,freshChecks:3,freshMatches:2});
  const total=cacheRunSummary(store.getSnapshot());assert.equal(total.freshChecks,3);assert.equal(total.freshMatches,2);assert.equal(total.hits,0);
  const html=renderToStaticMarkup(React.createElement(FileReadCacheSettings,{enabled:false,onChange:()=>{},freshEnabled:true,onFreshChange:()=>{}}));
  assert.match(html,/只读重复回灌/);assert.match(html,/未计入文件缓存命中/);
  // Tooltip descriptions mount on interaction, not during server rendering.
  assert.match(fs.readFileSync(new URL('../src/components/FileReadCacheSettings.tsx',import.meta.url),'utf8'),/Git和索引工具每次都真实查询/);
  assert.match(html,/aria-label="只读重复回灌"/);
});
for(const tool of ['list_dir','git_status','git_diff','git_list_files']){
  test(`真实${tool}和Agent三次查询保持3次宿主调用，正文复用减少回灌`,async()=>{
    const off=await fixture(tool,'off'),on=await fixture(tool,'on');
    for(const result of [off,on]){assert.equal(result.queries,3);assert.equal(result.probes,0);assert.equal(result.fetches,4);assert.equal(result.events.length,3);assert.ok(result.events.every(e=>e.success));}
    assert.equal(on.stats.freshChecks,3);assert.equal(on.stats.freshMatches,2);assert.equal(on.stats.hits,0);
    assert.equal(on.finalMessages.filter(m=>m.content.includes('fresh_query')).length,2);assert.ok(on.bodyChars<off.bodyChars/2);
    console.log('EVIDENCE fresh '+JSON.stringify({tool,off:{queries:off.queries,bodyChars:off.bodyChars},on:{queries:on.queries,bodyChars:on.bodyChars,stats:on.stats},boundary:'Actual Node filesystem/Git and Agent; SSE usage fixture; every query still executes'}));
  });
  test(`真实${tool}外部变化使新结果ID改变，撤权失败不复用旧正文`,async()=>{
    const changed=await fixture(tool,'change');assert.equal(changed.queries,3);assert.equal(changed.stats.freshMatches,1);
    const changedEvidence=tool==='git_diff'?'external diff change':'outside-created.txt';
    assert.ok(JSON.stringify(changed.events[1].result).includes(changedEvidence));assert.notEqual(changed.events[0].cache.reference,changed.events[1].cache.reference);assert.equal(changed.events[2].cache.hit,true);
    assert.equal(changed.events[2].cache.reference,changed.events[1].cache.reference);
    const revoked=await fixture(tool,'revoke');assert.equal(revoked.queries,3);assert.equal(revoked.events[1].success,false);assert.equal(revoked.events[1].cache,undefined);assert.ok(!revoked.finalMessages.some(m=>m.content.includes('fresh_query')));
  });
}
test('实际目录/仓库路径消失后真实查询失败，不能由旧成功结果填补',async()=>{
  for(const tool of ['list_dir','git_status','git_diff','git_list_files']){const result=await fixture(tool,'remove');assert.equal(result.queries,3);assert.equal(result.events[0].success,true);assert.equal(result.events[1].success,false);assert.equal(result.events[1].cache,undefined);assert.equal(result.events[2].success,false);assert.equal(result.stats.freshMatches,0);assert.equal(result.stats.entries,0);}
});
test('实际headless第二次实时查询停止未确认优先取消，exit6且无第三次查询/后续模型',async()=>{
  const result=await fixture('git_status','stop');assert.equal(result.queries,2);assert.equal(result.fetches,2);assert.equal(result.terminal.exitCode,6);
  assert.equal(result.terminal.payload.failureKind,'stop_unconfirmed');assert.equal(result.terminal.payload.stopFailure.operation,'fresh-status');
  assert.equal(result.runs.runs.at(-1).ended,true);assert.equal(result.runs.runs.at(-1).stats.entries,0);
});
test('真实Agent途中关闭fresh，当前仍2匹配，下一循环3查询但零fresh计数',async()=>{
  const result=await fixture('list_dir','toggle');assert.equal(result.stats.freshMatches,2);assert.equal(result.next.queries,3);assert.equal(result.next.stats.freshChecks,0);assert.equal(result.next.stats.freshMatches,0);
  assert.deepEqual(result.runs.runs.map(r=>r.freshEnabled),[true,false]);
});
