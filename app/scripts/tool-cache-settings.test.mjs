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
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-cache-settings-'));
fs.writeFileSync(path.join(root,'source.txt'),'缓存设置实际文件 '.repeat(700));
installGlobals(root,true);window.__CODEGHOST_TEST__=true;globalThis.React=React;
const { getAgentSettings,saveAgentSettings }=await import('../src/api/agentSettings.ts');
const { persistentStorage }=await import('../src/api/persistentKv.ts');
const { ToolResultCache }=await import('../src/api/toolResultCache.ts');
const { createToolCacheRunStore,toolCacheRuns,MAX_TOOL_CACHE_RUNS }=await import('../src/api/toolCacheRuns.ts');
const { FileReadCacheSettings,cacheRunSummary }=await import('../src/components/FileReadCacheSettings.tsx');
const zero={hits:0,misses:0,invalidations:0,entries:0,bytes:0,references:0,avoidedChars:0,freshChecks:0,freshMatches:0};
const call={name:'read_file',arguments:{path:'source.txt'}};
function fixture(mode){return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./fixtures/tool-cache-agent-process.mjs',import.meta.url)),root,mode],
    {cwd:fileURLToPath(new URL('..',import.meta.url)),windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let summary;let output='';const timer=setTimeout(()=>{child.kill();reject(new Error('fixture timeout'));},60000);
  child.stdout.on('data',c=>{output+=c;});child.stderr.on('data',c=>{output+=c;});child.on('message',m=>{summary=m;});
  child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{clearTimeout(timer);code||!summary?reject(new Error(output)):resolve(summary);});
});}
test('持久缓存开关旧配置默认开启，仅boolean false关闭，保存规范化',()=>{
  for(const value of [undefined,null,'false',0,true]){
    persistentStorage.setItem('codeghost.agent-settings.v1',JSON.stringify(value===undefined?{}:{fileReadCacheEnabled:value}));
    assert.equal(getAgentSettings().fileReadCacheEnabled,true);
  }
  saveAgentSettings({...getAgentSettings(),fileReadCacheEnabled:false});assert.equal(getAgentSettings().fileReadCacheEnabled,false);
  assert.equal(JSON.parse(persistentStorage.getItem('codeghost.agent-settings.v1')).fileReadCacheEnabled,false);
  saveAgentSettings({...getAgentSettings(),fileReadCacheEnabled:'invalid'});assert.equal(getAgentSettings().fileReadCacheEnabled,true);
  persistentStorage.setItem('codeghost.agent-settings.v1','{"fileReadCacheEnabled":false,"userSkills":[]}');
  assert.equal(getAgentSettings().fileReadCacheEnabled,false);
});
test('关闭缓存直接执行，不调用probe、不附cache也不缩短模型正文，取消/停止仍保留',async()=>{
  let probes=0,executions=0;const cache=new ToolResultCache(root,async()=>{probes++;throw new Error('must not probe');},undefined,{enabled:false});
  const run=async()=>{executions++;return {success:true,result:'raw body'};};
  for(let i=0;i<3;i++){const result=await cache.execute(call,undefined,run);assert.equal(result.cache,undefined);assert.equal(cache.modelContent(result,'raw body',[]),'raw body');}
  assert.equal(probes,0);assert.equal(executions,3);assert.deepEqual(cache.getStats(),zero);
  await assert.rejects(cache.execute(call,AbortSignal.abort(),run));assert.equal(executions,3);
  const failure={success:false,error:'stop',stopFailure:{kind:'git_stop_unconfirmed'}};
  assert.equal(await cache.execute(call,undefined,async()=>failure),failure);
});
test('同一进程并发运行计数独立、快照不可变、监听器异常不污染执行，finish仅一次且释放内存显示',()=>{
  const store=createToolCacheRunStore();const a=store.begin(true),b=store.begin(false);
  const before=store.getSnapshot();let notices=0;const unsubscribe=store.subscribe(()=>{notices++;});store.subscribe(()=>{throw new Error('listener');});
  const input={...zero,hits:2,misses:1,entries:1,bytes:100,references:2,avoidedChars:800};
  a.update(input);input.hits=99;
  assert.equal(before.runs[0].stats.hits,0);assert.equal(store.getSnapshot().runs[0].stats.hits,2);
  assert.throws(()=>{store.getSnapshot().runs[0].stats.hits=100;},TypeError);
  a.finish({...zero,hits:2,misses:1,entries:1,bytes:100});b.finish(zero);
  const ended=store.getSnapshot();assert.ok(ended.runs.every(r=>r.ended));assert.equal(ended.runs[0].stats.entries,0);assert.equal(ended.runs[0].stats.bytes,0);
  assert.equal(ended.runs[0].enabled,true);assert.equal(ended.runs[1].enabled,false);
  a.update(input);a.finish(input);assert.equal(store.getSnapshot(),ended);
  const total=cacheRunSummary(ended);assert.equal(total.hits,2);assert.equal(total.active,0);assert.equal(total.entries,0);
  assert.equal(notices,3);unsubscribe();store.begin(true);assert.equal(notices,3);
  assert.doesNotMatch(JSON.stringify(ended),/source.txt|password|prompt|workspace|session/);
});
test('最近32运行淘汰明确计数，旧活跃记录不会复活，非法统计归零',()=>{
  const store=createToolCacheRunStore();const first=store.begin(true);
  for(let i=0;i<MAX_TOOL_CACHE_RUNS+4;i++)store.begin(i%2===0).finish({...zero,hits:1});
  const snapshot=store.getSnapshot();assert.equal(snapshot.runs.length,32);assert.equal(snapshot.omittedRuns,5);
  first.update({...zero,hits:999});first.finish(zero);assert.equal(store.getSnapshot(),snapshot);
  const row=store.begin(true);row.update({...zero,hits:NaN,misses:-1,bytes:Infinity,references:'invalid'});
  assert.deepEqual(store.getSnapshot().runs.at(-1).stats,zero);
});
test('缓存遥测回调抛错不能丢失真实结果或命中状态，设置组件准确区分字符与费用',async()=>{
  const cache=new ToolResultCache(root,async()=>({workspace:root,fingerprint:'a'.repeat(64)}),undefined,{onStats:()=>{throw new Error('telemetry');}});
  const perform=async()=>({success:true,result:'complete'});await cache.execute(call,undefined,perform);assert.equal((await cache.execute(call,undefined,perform)).cache.hit,true);
  const record=toolCacheRuns.begin(true);record.update({...zero,hits:2,misses:1,entries:1,bytes:300,references:2,avoidedChars:1000});record.finish({...zero,hits:2,misses:1,entries:1,bytes:300,references:2,avoidedChars:1000});
  const html=renderToStaticMarkup(React.createElement(FileReadCacheSettings,{enabled:false,onChange:()=>{}}));
  assert.match(html,/role="switch"/);assert.match(html,/aria-checked="false"/);
  // Help tooltip content is interaction-mounted; verify its production prop,
  // while the real server-rendered control retains the accessible label.
  assert.match(fs.readFileSync(new URL('../src/components/FileReadCacheSettings.tsx',import.meta.url),'utf8'),/description=\{"从下一次工具运行生效/);
  assert.match(html,/aria-label="文件读取缓存"/);
  assert.match(html,/命中 2/);assert.match(html,/1,000/);assert.match(html,/不是 Token、费用或延迟节省/);assert.match(html,/只覆盖成功 read_file/);
});
test('实际Agent开关关闭零probe三次读取，与开关开启输出对比且结束记录已释放',async()=>{
  const off=await fixture('settings-off'),on=await fixture('cache');
  assert.equal(off.reads,3);assert.equal(off.probes,0);assert.deepEqual(off.result.stats,zero);assert.equal(off.runSnapshot.runs[0].enabled,false);
  assert.equal(on.reads,1);assert.equal(on.probes,4);assert.equal(on.result.stats.hits,2);
  assert.equal(on.runSnapshot.runs[0].ended,true);assert.equal(on.runSnapshot.runs[0].stats.entries,0);assert.equal(on.runSnapshot.runs[0].stats.bytes,0);
  assert.equal(on.runSnapshot.runs[0].stats.hits,2);assert.equal(on.runSnapshot.runs[0].stats.references,2);
  assert.equal(off.fetches,4);assert.equal(on.fetches,4);assert.ok(on.lastToolBodyChars<off.lastToolBodyChars/2);
  console.log('EVIDENCE settings Agent '+JSON.stringify({off:{reads:off.reads,probes:off.probes,fetches:off.fetches,bodyChars:off.lastToolBodyChars},on:{reads:on.reads,probes:on.probes,fetches:on.fetches,bodyChars:on.lastToolBodyChars,run:on.runSnapshot.runs[0]},boundary:'Actual files/Agent; explicit SSE and billing usage fixture; chars not paid-token proof'}));
});
test('实际Agent运行中关缓存，当前任务仍命中，下个任务关闭零probe，新记录不继承',async()=>{
  const summary=await fixture('settings-toggle');assert.equal(summary.reads,1);assert.equal(summary.probes,4);assert.equal(summary.result.stats.hits,2);
  assert.equal(summary.next.reads,3);assert.equal(summary.next.probes,0);assert.equal(summary.next.fetches,4);assert.deepEqual(summary.next.stats,zero);
  assert.deepEqual(summary.runSnapshot.runs.map(r=>[r.enabled,r.ended,r.stats.hits,r.stats.entries]),[[true,true,2,0],[false,true,0,0]]);
});
test('真实Agent取消后finally完成统计和释放缓存，记录保持失败前的计数',async()=>{
  const summary=await fixture('abort');assert.ok(summary.rejected);assert.equal(summary.fetches,1);assert.equal(summary.reads,1);
  assert.equal(summary.runSnapshot.runs.length,1);const run=summary.runSnapshot.runs[0];assert.equal(run.ended,true);assert.equal(run.stats.misses,1);assert.equal(run.stats.entries,0);assert.equal(run.stats.bytes,0);
});
process.on('exit',()=>console.log(`EVIDENCE cache setting/store fixtures retained ${root}; no file paths or prompts in telemetry; no stash/clean/reset`));
