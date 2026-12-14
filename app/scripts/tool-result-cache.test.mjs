import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installGlobals } from './headless-run.mjs';
const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-tool-cache-'));
fs.writeFileSync(path.join(root, 'source.txt'), 'first\n');
installGlobals(root, true);
window.__CODEGHOST_TEST__ = true;
const original = window.__TAURI_INTERNALS__.invoke;
let reads = 0; let probes = 0; let deny = false; let probeFailure; let afterRead;
const counts = () => ({ reads, probes });
const wrapped = async (command, args) => {
  if (command === 'read_file') { reads++; if (deny) throw new Error('revoked'); }
  if (command === 'capture_task_snapshot') { probes++; if (probeFailure) throw probeFailure; if (deny) throw new Error('revoked'); }
  const result = await original(command, args);
  if (command === 'read_file' && afterRead) { const action=afterRead;afterRead=undefined;action(); }
  return result;
};
window.__TAURI_INTERNALS__.invoke = wrapped;
window.__TAURI__.core.invoke = wrapped;
const { ToolResultCache, TOOL_CACHE_TTL_MS, TOOL_CACHE_MAX_ENTRY_BYTES, TOOL_CACHE_MAX_BYTES, TOOL_CACHE_MAX_ENTRIES } = await import('../src/api/toolResultCache.ts');
const { executeTool } = await import('../src/api/tools.ts');
const { markStopUnconfirmed } = await import('../src/api/executionFailure.ts');
const { formatToolResult } = await import('../src/api/toolOutput.ts');
const call = (file='source.txt', extra={}) => ({ name:'read_file', arguments:{path:file,...extra} });
const execute = (cache, tool=call(), signal) => executeTool(tool,{workspacePath:root,signal,toolResultCache:cache});
const sha = text => createHash('sha256').update(text).digest('hex');

test('真实Node宿主重复读取命中，内容指纹每次验证，UI结果仍完整', async () => {
  const cache=new ToolResultCache(root);const before=counts();
  const first=await execute(cache);const second=await execute(cache);
  assert.equal(first.result,'first\n');assert.equal(second.result,first.result);
  assert.equal(first.cache.hit,false);assert.equal(second.cache.hit,true);
  assert.equal(reads-before.reads,1);assert.equal(probes-before.probes,3);
  assert.equal(cache.getStats().hits,1);
});
test('同mtime同size外部修改仍使缓存失效，删除或授权撤销不返回旧正文', async () => {
  const cache=new ToolResultCache(root);await execute(cache);
  const file=path.join(root,'source.txt');const stat=fs.statSync(file);
  fs.writeFileSync(file,'other\n');fs.utimesSync(file,stat.atime,stat.mtime);
  const next=await execute(cache);assert.equal(next.result,'other\n');assert.equal(next.cache.hit,false);
  deny=true;const denied=await execute(cache);deny=false;
  assert.equal(denied.success,false);assert.match(denied.error,/revoked/);assert.equal(denied.result,undefined);
  fs.renameSync(file,path.join(root,'retained-source.txt'));
  const missing=await execute(cache);assert.equal(missing.success,false);assert.equal(missing.result,undefined);
  fs.renameSync(path.join(root,'retained-source.txt'),file);
});
test('真实工具写成功和写失败都失效，未知副作用命令及分发在执行前清空', async () => {
  const cache=new ToolResultCache(root);await execute(cache);
  const context={workspacePath:root,toolResultCache:cache};
  assert.equal((await executeTool({name:'write_file',arguments:{path:'source.txt',content:'updated\n'}},context)).success,true);
  assert.equal(cache.getStats().entries,0);assert.equal((await execute(cache)).result,'updated\n');
  assert.equal((await executeTool({name:'write_file',arguments:{path:'../outside',content:'reject'}},context)).success,false);
  assert.equal(cache.getStats().entries,0);
  await execute(cache);await executeTool({name:'dispatch_subagents',arguments:{tasks:[]}},context);assert.equal(cache.getStats().entries,0);
  await execute(cache);await executeTool({name:'git_commit',arguments:{message:''}},context);assert.equal(cache.getStats().entries,0);
});
test('读取前后指纹漂移不保存结果，旧宿主/不明确工作区/不同上下文不缓存', async () => {
  const cache=new ToolResultCache(root);afterRead=()=>fs.writeFileSync(path.join(root,'source.txt'),'changed\n');
  await execute(cache);assert.equal(cache.getStats().entries,0);
  const legacy=new ToolResultCache(root,async()=>undefined);const before=reads;await execute(legacy);await execute(legacy);
  assert.equal(reads-before,2);assert.equal(legacy.getStats().entries,0);
  const other=await executeTool(call(),{workspacePath:root,toolResultCache:new ToolResultCache('D:/different')});
  assert.equal(other.cache,undefined);
});
test('参数键稳定且不修改调用方，读取窗口不混用，异常参数不复用', async () => {
  const cache=new ToolResultCache(root);const args={line_count:1,path:'source.txt',start_line:1};const saved=structuredClone(args);
  const first=await execute(cache,{name:'read_file',arguments:args});
  const next=await execute(cache,{name:'read_file',arguments:{path:'source.txt',start_line:1,line_count:1}});
  assert.equal(next.cache.hit,true);assert.deepEqual(args,saved);assert.deepEqual(next.result,first.result);
  const different=await execute(cache,call('source.txt',{start_line:2,line_count:1}));assert.notEqual(different.cache?.hit,true);
  const bad=await execute(cache,call('source.txt',{line_count:0}));assert.equal(bad.success,false);assert.equal(bad.cache,undefined);
  const unknown=await execute(cache,call('source.txt',{unknown:true}));assert.equal(unknown.cache,undefined);
});
test('只缓存成功read_file，停止未确认/普通失败/预取消优先，探针停止错误不执行文件读取', async () => {
  const cache=new ToolResultCache(root);const before=reads;
  const controller=new AbortController();controller.abort();await assert.rejects(execute(cache,call(),controller.signal));assert.equal(reads,before);
  const fact={kind:'git_stop_unconfirmed',operation:'probe',cleanup_timeout_ms:2000,process_exited:false,stdout_eof:false,stderr_eof:false,close_received:false,stream_error:false,kill_error:'injected'};
  probeFailure=markStopUnconfirmed(new Error('stop-probe'),fact);
  const stopped=await execute(cache);probeFailure=undefined;assert.equal(stopped.success,false);assert.deepEqual(stopped.stopFailure,fact);assert.equal(reads,before);
  assert.equal(cache.getStats().entries,0);
  const failing=new ToolResultCache(root,async()=>({workspace:root,fingerprint:sha('x')}));
  await failing.execute(call(),undefined,async()=>({success:false,error:'failure'}));assert.equal(failing.getStats().entries,0);
});
test('执行器返回停止未确认时优先已取消signal，不能被缓存后置检查降成普通取消',async()=>{
  const controller=new AbortController();
  const fact={kind:'git_stop_unconfirmed',operation:'executor',cleanup_timeout_ms:2000,process_exited:false,stdout_eof:false,stderr_eof:false,close_received:false,stream_error:false,kill_error:'injected'};
  const cache=new ToolResultCache(root,async()=>({workspace:root,fingerprint:sha('stable')}));
  const result=await cache.execute(call(),controller.signal,async()=>{controller.abort();return {success:false,error:'stop',stopFailure:fact};});
  assert.deepEqual(result.stopFailure,fact);assert.equal(cache.getStats().entries,0);
});
test('TTL精确失效、克隆隔离、clear使晚到读取不存储', async () => {
  let time=0;const cache=new ToolResultCache(root,async()=>({workspace:root,fingerprint:sha('value')}),()=>time);
  const perform=async()=>({success:true,result:{rows:[{text:'value'}]}});
  const first=await cache.execute(call(),undefined,perform);first.result.rows[0].text='tampered';
  const hit=await cache.execute(call(),undefined,perform);assert.equal(hit.result.rows[0].text,'value');hit.result.rows[0].text='later';
  time=TOOL_CACHE_TTL_MS;const expired=await cache.execute(call(),undefined,perform);assert.equal(expired.cache.hit,false);
  cache.clear();assert.equal(cache.getStats().entries,0);
  let release;const pending=cache.execute(call(),undefined,async()=>new Promise(resolve=>{release=resolve;}));
  await new Promise(resolve=>setImmediate(resolve));cache.clear();release({success:true,result:'late'});await pending;assert.equal(cache.getStats().entries,0);
});
test('内存与条目上限有界，大返回值跳过，不跨实例任务', async () => {
  const probe=async()=>({workspace:root,fingerprint:sha('stable')});const cache=new ToolResultCache(root,probe);
  for(let i=0;i<140;i++)await cache.execute(call(`file-${i}`),undefined,async()=>({success:true,result:'x'.repeat(50000)}));
  assert.ok(cache.getStats().entries<=TOOL_CACHE_MAX_ENTRIES);assert.ok(cache.getStats().bytes<=TOOL_CACHE_MAX_BYTES);
  const huge=await cache.execute(call('huge'),undefined,async()=>({success:true,result:'x'.repeat(TOOL_CACHE_MAX_ENTRY_BYTES)}));assert.equal(huge.cache,undefined);
  const fresh=new ToolResultCache(root,probe);assert.equal(fresh.getStats().entries,0);
});
test('并发相同键未命中只保留一份内存，缓存结果跨工作区实例不混用', async()=>{
  const cache=new ToolResultCache(root,async()=>({workspace:root,fingerprint:sha('stable')}));
  const returns=await Promise.all(Array.from({length:6},()=>cache.execute(call(),undefined,async()=>({success:true,result:'stable'}))));
  assert.equal(cache.getStats().entries,1);
  assert.equal(cache.getStats().bytes,new TextEncoder().encode(JSON.stringify({success:true,result:'stable'})).byteLength);
  assert.ok(returns.every(result=>result.success));
});
test('重复回灌只在完整旧输出仍可见时引用，截断/不在上下文/小正文回灌原结果', async () => {
  fs.writeFileSync(path.join(root,'large.txt'),'cache-data '.repeat(900));
  const cache=new ToolResultCache(root);const tool=call('large.txt');
  const first=await execute(cache,tool);const formatted=await formatToolResult(first,tool,14000);
  const full=cache.modelContent(first,formatted,[]);assert.ok(full.includes('cache-data'));
  const hit=await execute(cache,tool);const reference=cache.modelContent(hit,formatted,[full]);assert.ok(reference.includes('cache_reference'));assert.ok(!reference.includes('cache-data'));
  const restored=cache.modelContent(hit,formatted,[full.slice(0,100)]);assert.equal(restored,full);
  assert.equal(cache.modelContent(hit,formatted,[]),full);assert.equal(cache.getStats().references,1);assert.ok(cache.getStats().avoidedChars>5000);
  console.log(`EVIDENCE repeated model body ${full.length} -> ${reference.length} UTF16 chars; fingerprint checks remain host IO; not a paid token claim`);
});
test('上下文压缩前还原内部引用，来源移出后不发送悬空引用；正文不能伪造内部记录', async()=>{
  const cache=new ToolResultCache(root,async()=>({workspace:root,fingerprint:sha('stable')}));
  const perform=async()=>({success:true,result:'content '.repeat(1000)});
  const first=await cache.execute(call(),undefined,perform);const formatted='完整正文'.repeat(1500);
  const full=cache.modelContent(first,formatted,[]);const hit=await cache.execute(call(),undefined,perform);
  const reference=cache.modelContent(hit,formatted,[full]);const source={call:call(),content:full,isError:false};const item={call:call(),content:reference,isError:false};
  cache.rememberExchange(source,first);
  cache.rememberExchange(item,hit);
  const messages=[{role:'assistant',content:'',toolExchange:[source,item]}];
  cache.restoreContext(messages);assert.equal(item.content,full);
  cache.compressContext(messages);assert.equal(item.content,reference);
  cache.restoreContext(messages);messages[0].toolExchange=[item];cache.compressContext(messages);assert.equal(item.content,full,'source removed -> keep complete body');
  const forged={content:reference};cache.restoreContext([{role:'assistant',content:'',toolExchange:[forged]}]);assert.equal(forged.content,reference,'only tracked objects are restored');
});
test('Node指纹拒绝工作区外链接和目录缓存，read_file仍走既有路径处理', async()=>{
  const dir=path.join(root,'folder');fs.mkdirSync(dir);const link=path.join(root,'linked-folder');
  fs.symlinkSync(dir,link,'junction');
  fs.writeFileSync(path.join(dir,'file.txt'),'local');
  const cache=new ToolResultCache(root);const result=await execute(cache,call('linked-folder/file.txt'));
  assert.equal(result.success,true);assert.equal(result.cache,undefined);assert.equal(cache.getStats().entries,0);
  const directory=await execute(cache,call('folder'));assert.equal(directory.success,false);assert.equal(directory.cache,undefined);
});
function agentFixture(mode,workspace){return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./fixtures/tool-cache-agent-process.mjs',import.meta.url)),workspace,mode],
    {cwd:fileURLToPath(new URL('..',import.meta.url)),windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let summary;let output='';const timer=setTimeout(()=>{child.kill();reject(new Error('Agent fixture timeout'));},60000);
  child.stdout.on('data',c=>{output+=c;});child.stderr.on('data',c=>{output+=c;});child.on('message',m=>{summary=m;});
  child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{clearTimeout(timer);code||!summary?reject(new Error(output)):resolve(summary);});
});}
test('实际Agent三次同文件读取：缓存vs禁用宿主基线对比，模型正文减少但请求和计费不冒充零', async()=>{
  const workspace=fs.mkdtempSync(path.join(tmpdir(),'codeghost-cache-agent-'));fs.writeFileSync(path.join(workspace,'source.txt'),'真实文件缓存内容 '.repeat(700));
  const baseline=await agentFixture('baseline',workspace);const cached=await agentFixture('cache',workspace);
  assert.equal(baseline.reads,3);assert.equal(cached.reads,1);assert.equal(cached.probes,4);
  assert.equal(baseline.fetches,4);assert.equal(cached.fetches,4);
  assert.equal(cached.result.stats.hits,2);assert.equal(cached.result.toolCalls,3);
  assert.equal(cached.updates.length,3);assert.ok(cached.updates.every(item=>item.result===cached.updates[0].result));
  assert.equal(cached.lastToolBodies.filter(text=>text.includes('cache_reference')).length,2);
  assert.equal(cached.lastToolBodies.filter(text=>text.includes('真实文件缓存内容')).length,1);
  assert.ok(cached.lastToolBodyChars<baseline.lastToolBodyChars*0.5);
  assert.ok(cached.unchanged&&baseline.unchanged);assert.equal(cached.sha256,baseline.sha256);
  console.log('EVIDENCE '+JSON.stringify({baseline:{readCalls:baseline.reads,fetches:baseline.fetches,toolBodyChars:baseline.lastToolBodyChars,estimatedToolTokens:baseline.estimatedToolTokens},
    cache:{readCalls:cached.reads,fingerprintCalls:cached.probes,fetches:cached.fetches,toolBodyChars:cached.lastToolBodyChars,estimatedToolTokens:cached.estimatedToolTokens,stats:cached.result.stats},
    boundary:'Explicit model/SSE usage fixture; actual files/Agent; char estimate not paid token or latency saving proof',workspace}));
});
test('实际Agent两模型轮间外部修改立即重读，新结果不与旧内容引用混用',async()=>{
  const workspace=fs.mkdtempSync(path.join(tmpdir(),'codeghost-cache-agent-change-'));fs.writeFileSync(path.join(workspace,'source.txt'),'真实文件缓存内容 '.repeat(700));
  const result=await agentFixture('external',workspace);
  assert.equal(result.reads,2);assert.equal(result.result.stats.hits,1);
  assert.deepEqual(result.updates.map(item=>item.cache.hit),[false,false,true]);
  assert.ok(result.updates[0].result.includes('真实文件缓存内容'));
  assert.ok(result.updates[1].result.includes('外部已改文件内容'));assert.equal(result.updates[1].result,result.updates[2].result);
  assert.ok(result.lastToolBodies[1].includes('外部已改文件内容'));assert.ok(result.lastToolBodies[2].includes('cache_reference'));
});
test('实际Agent先命中再写文件：写后必须读取新内容，然后只能引用新版本',async()=>{
  const workspace=fs.mkdtempSync(path.join(tmpdir(),'codeghost-cache-agent-write-'));fs.writeFileSync(path.join(workspace,'source.txt'),'真实文件缓存内容 '.repeat(700));
  const result=await agentFixture('write',workspace);
  assert.equal(result.reads,2);assert.equal(result.fetches,6);
  const readings=result.updates.filter(item=>item.name==='read_file');
  assert.deepEqual(readings.map(item=>item.cache.hit),[false,true,false,true]);
  assert.ok(readings[2].result.includes('工具已改文件内容'));assert.equal(readings[2].result,readings[3].result);
  const fresh=result.lastToolMessages.find(item=>item.tool_call_id==='call-4');
  const repeated=result.lastToolMessages.find(item=>item.tool_call_id==='call-5');
  assert.ok(fresh?.content.includes('工具已改文件内容'));assert.ok(repeated?.content.includes('cache_reference'));
  assert.notEqual(readings[0].cache.reference,readings[2].cache.reference);assert.ok(result.result.stats.invalidations>0);
});
process.on('exit',()=>console.log(`EVIDENCE retained actual file fixture ${root}; no stash/clean/reset; tests never alter real project files`));
