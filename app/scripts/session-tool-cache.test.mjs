// Real runAgent and Node file bridge; model/SSE and usage are explicit fixtures.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { installGlobals } from './headless-run.mjs';
test('目录执行缓存独立完整回归入口', async () => {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap', fileURLToPath(new URL('./directory-tool-cache.test.mjs', import.meta.url))],
      { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, NODE_TEST_CONTEXT: undefined }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = ''; const timer = setTimeout(() => { child.kill(); reject(Error('directory cache regression timeout')); }, 120000);
    child.stdout.on('data', chunk => { logs += chunk; }); child.stderr.on('data', chunk => { logs += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer);
      code === 0 && /# tests [1-9]\d*/.test(logs) && /# fail 0\b/.test(logs) ? resolve() : reject(Error(logs));
    });
  });
});
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-session-cache-'));
test('任务P查询缓存、增量记忆、收益汇总与编程闭环完整回归入口', async () => {
  const files = ['query-execution-cache.test.mjs', 'task-p-observation-memory.test.mjs',
    'task-p-benefit-report.test.mjs', 'programming-deadline.test.mjs'];
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap',
      ...files.map(file => fileURLToPath(new URL(file, import.meta.url)))],
    { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    const timer = setTimeout(() => { child.kill(); reject(Error('task P regression timeout')); }, 120000);
    child.stdout.on('data', chunk => { logs += chunk; }); child.stderr.on('data', chunk => { logs += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      code === 0 && /# tests [1-9]\d*/.test(logs) && /# fail 0\b/.test(logs) ? resolve() : reject(Error(logs));
    });
  });
});
fs.writeFileSync(path.join(root,'source.txt'),'original');
installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {ToolResultCache,TOOL_CACHE_TTL_MS,TOOL_CACHE_MAX_BYTES,TOOL_CACHE_MAX_ENTRIES}=await import('../src/api/toolResultCache.ts');
const {createSessionFileCache,MAX_IDLE_FILE_CACHE_SESSIONS,sessionFileCache}=await import('../src/api/sessionFileCache.ts');
const {executeTool}=await import('../src/api/tools.ts');
const {saveAgentSettings,getAgentSettings}=await import('../src/api/agentSettings.ts');
const call={name:'read_file',arguments:{path:'source.txt'}};
const sha=text=>createHash('sha256').update(text).digest('hex');
const clock=()=>100;
const seed=(text='value',key='x')=>({key,stamp:{workspace:root,fingerprint:sha(text)},result:{success:true,result:text},at:100,bytes:Buffer.byteLength(JSON.stringify({success:true,result:text}))});

test('跨轮移交仅携带完整文件结果，不携带引用来源或实时查询',async()=>{
  const first=new ToolResultCache(root,undefined,clock,{freshEnabled:true});
  const perform=cache=>executeTool(call,{workspacePath:root,toolResultCache:cache});
  const read=await perform(first);
  await first.execute({name:'list_dir',arguments:{}},undefined,async()=>({success:true,result:['a']}));
  const rows=first.readEntries();assert.equal(rows.length,1);
  const formatted='original '.repeat(1000);const previous=first.modelContent(read,formatted,[]);
  const item={call,content:previous};first.rememberExchange(item,read);
  const next=new ToolResultCache(root,undefined,clock,{readEntries:rows});
  const hit=await perform(next);assert.equal(hit.cache.hit,true);
  const visible=next.visibleOutputs([{role:'assistant',content:'',toolExchange:[item]}]);assert.deepEqual(visible,[]);
  assert.ok(!next.modelContent(hit,formatted,visible).includes('cache_reference'));
  rows[0].result.result='mutated';assert.equal((await perform(next)).result,'original');
});
test('跨轮仍执行授权和内容校验，同大小外改/缺失/撤权不能返回旧正文',async()=>{
  let text='first';let denied=false;
  const probe=async()=>{if(denied)throw Error('revoked');return {workspace:root,fingerprint:sha(text)};};
  let reads=0;
  const perform=()=>{reads++;return Promise.resolve({success:!denied,...(denied?{error:'revoked'}:{result:text})});};
  const first=new ToolResultCache(root,probe,clock);await first.execute(call,undefined,perform);
  const next=new ToolResultCache(root,probe,clock,{readEntries:first.readEntries()});
  text='other';const changed=await next.execute(call,undefined,perform);assert.equal(changed.result,'other');assert.equal(changed.cache.hit,false);
  denied=true;const failure=await next.execute(call,undefined,perform);assert.equal(failure.success,false);assert.equal(failure.result,undefined);
  assert.equal(next.readEntries().length,0);assert.equal(reads,3);
});
test('会话/工作区隔离、关闭删除归档清除后晚到结果不能复活',()=>{
  const store=createSessionFileCache(clock);
  const first=store.begin('a',root,true);first.finish([seed()]);
  const different=store.begin('b',root,true);assert.equal(different.entries.length,0);different.finish([]);
  const same=store.begin('a',root,true);assert.equal(same.entries.length,1);same.finish([seed()]);
  const moved=store.begin('a',root+'-other',true);assert.equal(moved.entries.length,0);
  store.discard('a');moved.finish([seed()]);assert.equal(store.getSnapshot().bytes,0);
  const active=store.begin('a',root,true);store.begin(undefined,root,false);active.finish([seed()]);assert.equal(store.getSnapshot().bytes,0);
});
test('并发同会话不能互相回写；其他任务命令/Hook清除待复用结果',()=>{
  const store=createSessionFileCache(clock);
  const a=store.begin('a',root,true),b=store.begin('a',root,true),c=store.begin('a',root,true);
  c.finish([seed()]);assert.equal(store.getSnapshot().bytes,0);a.finish([seed()]);b.finish([seed()]);assert.equal(store.getSnapshot().bytes,0);
  store.begin('a',root,true).finish([seed()]);
  const other=store.begin(undefined,root,true);other.invalidate();assert.equal(store.getSnapshot().bytes,0);
  const pending=store.begin('b',root,true);store.begin('a',root,true).invalidate();pending.finish([seed()]);assert.equal(store.getSnapshot().bytes,0);
});
test('跨会话失效同时清除活动代数，挂起探针不能命中旧正文',async()=>{
  const store=createSessionFileCache(clock);const b=store.begin('b',root,true);
  let text='old',pending=false,release;
  const probe=()=>pending?new Promise(resolve=>{release=()=>resolve({workspace:root,fingerprint:sha('old')});}):Promise.resolve({workspace:root,fingerprint:sha(text)});
  const cache=new ToolResultCache(root,probe,clock,{onInvalidate:b.invalidate});b.bindInvalidation(()=>cache.clearLocal());
  const perform=()=>Promise.resolve({success:true,result:text});
  await cache.execute(call,undefined,perform);pending=true;
  const late=cache.execute(call,undefined,perform);await new Promise(resolve=>setImmediate(resolve));
  store.begin('a',root,true).invalidate();text='new';pending=false;release();
  const result=await late;assert.equal(result.result,'new');assert.notEqual(result.cache?.hit,true);assert.equal(cache.readEntries().length,0);
  b.finish(cache.readEntries());
});
test('非提示Hook在前后清缓存；提示Hook无宿主副作用仍保留',async()=>{
  const {runHooks}=await import('../src/api/hooks.ts');
  const {newAgentHook}=await import('../src/api/agentSettings.ts');
  const settings=getAgentSettings();
  const hook={...newAgentHook(),enabled:true,event:'task_complete',kind:'command',command:'fixture-command'};
  sessionFileCache.begin('existing',root,true).finish([seed()]);
  let calls=0;
  await runHooks({...settings,hooksEnabled:true,hooks:[hook]},'task_complete',{},async()=>{
    calls++;assert.equal(sessionFileCache.getSnapshot().bytes,0);
    sessionFileCache.begin('during-hook',root,true).finish([seed()]);
    return {success:true,stdout:'',stderr:'',exit_code:0,diagnostics:[],test_failures:[]};
  });
  assert.equal(calls,1);assert.equal(sessionFileCache.getSnapshot().bytes,0);
  sessionFileCache.begin('existing',root,true).finish([seed()]);
  await runHooks({...settings,hooksEnabled:true,hooks:[{...hook,kind:'prompt',promptText:'fixture context'}]},'task_complete');
  assert.equal(sessionFileCache.getSnapshot().entries,1);sessionFileCache.discard();
});
test('TTL边界/时钟回退失效，总计八会话128项4MiB有界',()=>{
  let time=100;const store=createSessionFileCache(()=>time);
  for(let i=0;i<12;i++)store.begin(String(i),root,true).finish([seed()]);
  assert.equal(store.getSnapshot().sessions,MAX_IDLE_FILE_CACHE_SESSIONS);
  time+=TOOL_CACHE_TTL_MS;assert.equal(store.begin('11',root,true).entries.length,0);assert.equal(store.getSnapshot().bytes,0);
  time=100;store.begin('a',root,true).finish([seed()]);time=99;assert.equal(store.begin('a',root,true).entries.length,0);
  time=100;
  for(let i=0;i<8;i++)store.begin(String(i),root,true).finish(Array.from({length:30},(_,j)=>seed('x'.repeat(30000),String(j))));
  assert.ok(store.getSnapshot().bytes<=TOOL_CACHE_MAX_BYTES);assert.ok(store.getSnapshot().entries<=TOOL_CACHE_MAX_ENTRIES);
});
test('生产store删除/归档/切换目录仅在持久化成功后丢弃该会话缓存',async()=>{
  const {reducer,initialState}=await import('../src/store/store.tsx');
  const state={...initialState,mode:'work',sessionId:'owned',sessions:{...initialState.sessions,work:[{id:'owned',status:'done',messages:[],workspacePath:root}]}};
  for(const action of [
    {type:'MANAGE_SESSIONS',payload:{ids:['owned'],operation:'delete'}},
    {type:'MANAGE_SESSIONS',payload:{ids:['owned'],operation:'archive'}},
    {type:'ARCHIVE_SESSION',payload:{id:'owned',archived:true}},
    {type:'UPDATE_SESSION',payload:{id:'owned',patch:{workspacePath:root+'-next'}}},
    {type:'UPDATE_MODE_SESSION',payload:{mode:'work',id:'owned',patch:{workspacePath:root+'-next'}}},
  ]){
    sessionFileCache.begin('owned',root,true).finish([seed()]);
    reducer(state,action);assert.equal(sessionFileCache.getSnapshot().bytes,0,action.type);
  }
  sessionFileCache.begin('owned',root,true).finish([seed()]);
  reducer(state,{type:'UPDATE_SESSION',payload:{id:'owned',patch:{title:'retained'}}});assert.equal(sessionFileCache.getSnapshot().entries,1);
  reducer({...state,sessions:{...state.sessions,work:[{...state.sessions.work[0],status:'run'}]}},{type:'MANAGE_SESSIONS',payload:{ids:['owned'],operation:'delete'}});
  assert.equal(sessionFileCache.getSnapshot().entries,1);sessionFileCache.discard();
});
test('保存关闭设置即时丢弃空闲与在途回写资格；可再次开启但不恢复旧结果',()=>{
  sessionFileCache.discard();sessionFileCache.begin('a',root,true).finish([seed()]);
  const pending=sessionFileCache.begin('b',root,true);
  const settings=getAgentSettings();saveAgentSettings({...settings,fileReadCacheEnabled:false});
  pending.finish([seed()]);assert.equal(sessionFileCache.getSnapshot().bytes,0);
  saveAgentSettings({...settings,fileReadCacheEnabled:true});assert.equal(sessionFileCache.begin('a',root,true).entries.length,0);
  sessionFileCache.discard();
});

async function agentFixture(mode){
  const workspace=fs.mkdtempSync(path.join(tmpdir(),'codeghost-cross-turn-'));
  fs.writeFileSync(path.join(workspace,'source.txt'),'跨轮次真实文件 '.repeat(700));
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./fixtures/tool-cache-agent-process.mjs',import.meta.url)),workspace,mode],
      {cwd:fileURLToPath(new URL('..',import.meta.url)),windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
    let summary;let logs='';const timer=setTimeout(()=>{child.kill();reject(new Error('cross-turn timeout'));},60000);
    child.stdout.on('data',c=>logs+=c);child.stderr.on('data',c=>logs+=c);child.on('message',m=>summary=m);
    child.on('error',error=>{clearTimeout(timer);reject(error);});
    child.on('close',code=>{clearTimeout(timer);code||!summary?reject(new Error(logs)):resolve(summary);});
  });
}
test('完成Hook阶段抛错或取消不能保留跨轮结果',async()=>{
  for(const mode of ['closeout-error','closeout-abort']){
    const output=await agentFixture(mode);assert.ok(output.closeout?.error);assert.equal(output.closeout.idle.bytes,0);
  }
});
test('独立用户轮次同会话复用已验证文件，其他会话仍完整执行',async()=>{
  const output=await agentFixture('cross-turn');
  assert.deepEqual(output.turns.map(turn=>turn.reads),[1,0,1,1,3]);
  assert.deepEqual(output.turns.map(turn=>turn.probes),[4,3,4,4,0]);
  assert.deepEqual(output.turns.map(turn=>turn.fetches),[4,4,4,4,4]);
  assert.deepEqual(output.turns.map(turn=>turn.stats.hits),[2,3,2,2,0]);
  assert.equal(output.unchanged,true);
  for(const turn of output.turns){assert.ok(!turn.firstBody.includes('cache_reference'));assert.match(turn.firstBody,/跨轮次/);}
  assert.match(output.turns[3].firstBody,/跨轮次外部修改/);
  assert.ok(!output.turns[3].firstBody.includes('跨轮次真实文件'));
  assert.equal(output.turns[4].idle.bytes,0);
  console.log('EVIDENCE '+JSON.stringify({reads:output.turns.map(t=>t.reads),probes:output.turns.map(t=>t.probes),requests:output.turns.map(t=>t.fetches),boundary:'real files and Agent, fixture SSE/usage; no paid token or latency claim'}));
});
