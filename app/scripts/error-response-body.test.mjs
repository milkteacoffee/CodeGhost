import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'codeghost-error-body-')),true);window.__CODEGHOST_TEST__=true;
const {createPersistentKvFixture}=await import('../src/__tests__/persistent-kv-fixture.ts');
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed,formatProviderFailureMessage}=await import('../src/api/chat.ts');
const {classifyProviderFailure}=await import('../src/api/providerHealth.ts');
const original=window.__TAURI_INTERNALS__.invoke;
const invoke=createPersistentKvFixture(async(c,a)=>c==='get_api_key'?'explicit-error-body-key':original(c,a),new Map());window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
let requests=[],reads=0,cancels=0,activeProtocol='openai',makeResponse;
function setup(protocol='openai'){
 activeProtocol=protocol;requests=[];reads=0;cancels=0;
 config.saveProviderOverride('qwen',{enabled:true,protocol,baseUrl:'https://error-fixture.invalid/v1',models:['cheap','primary'],modelCapabilities:{cheap:{tools:true,contextTokens:200000},primary:{tools:true,contextTokens:200000}}});
 config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:[],modelOrder:{},advanced:{attemptsPerProvider:1}});config.resetProviderFailure('qwen');
}
const abortError=()=>Object.assign(new Error('explicit error-body transport abort'),{name:'AbortError'});
function response(chunks,status=404,extra={}){let i=0;return new Response(new ReadableStream({pull(s){reads++;if(i<chunks.length){s.enqueue(chunks[i++]);return;}s.close();},cancel(){cancels++;}}, {highWaterMark:0}),{status,headers:extra});}
const encode=s=>new TextEncoder().encode(s);
function success(){const content=activeProtocol==='anthropic'?'data: '+JSON.stringify({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'success'}})+'\n\ndata: '+JSON.stringify({type:'message_stop'})+'\n\n':activeProtocol==='responses'?'data: '+JSON.stringify({type:'response.output_text.delta',delta:'success'})+'\n\ndata: '+JSON.stringify({type:'response.completed',response:{status:'completed'}})+'\n\n':'data: '+JSON.stringify({choices:[{delta:{content:'success'}}]})+'\n\ndata: [DONE]\n\n';return new Response(content,{headers:{'content-type':'text/event-stream'}});}
globalThis.fetch=async(url,init)=>{requests.push(JSON.parse(init.body));return requests.length===1?makeResponse():success();};
const call=(options={},signal)=>streamChatDetailed('qwen','cheap',[{role:'user',content:'read task'}],()=>{},signal,[],'explicit-error-body-key',undefined,undefined,{maxAttempts:1,localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]},requireDeclaredCapabilities:true,economyUpgrade:{from:{providerId:'qwen',model:'cheap'},to:{providerId:'qwen',model:'primary'}},...options});
test('错误正文流超8192字节即停止读取取消，不因截断model_not_found升级',async()=>{
 setup();makeResponse=()=>response(Array.from({length:50},()=>encode('model_not_found '+ 'x'.repeat(1000))));let caught;try{await call();}catch(e){caught=e;}
 console.log(`EVIDENCE error-body limit:requests=${requests.length},reads=${reads},cancels=${cancels}`);
 assert.ok(caught);assert.equal(requests.length,1);assert.ok(reads<=10);assert.equal(cancels,1);assert.equal(caught.errorResponseIncomplete,true);assert.equal(classifyProviderFailure(caught).kind,'request');assert.match(caught.message,/8192/);
});
for(const protocol of ['openai','anthropic','responses'])test(`${protocol}完整错误正文仍识别404并升级一次，超限429不按片段推断`,async()=>{
 setup(protocol);makeResponse=()=>response([encode('{"error":{"message":"model_not_found"}}')]);const result=await call();assert.equal(result.model,'primary');assert.equal(requests.length,2);
 setup(protocol);makeResponse=()=>response([encode('quota exhausted model_not_found '+'x'.repeat(9000))],429,{'retry-after':'0'});await assert.rejects(call());assert.equal(requests.length,1);assert.equal(cancels,1);
});
test('精确8192字节完整正文可识别，8193字节与巨chunk均拒绝且不反复拷贝',async()=>{
 for(const size of [8192,8193,1024*1024]){setup();makeResponse=()=>response([encode('model_not_found'+' '.repeat(size-15))]);
  if(size===8192){const result=await call();assert.equal(result.model,'primary');assert.equal(reads,2);}else{await assert.rejects(call(),e=>e.errorResponseIncomplete===true);assert.equal(reads,1);assert.equal(cancels,1);assert.equal(requests.length,1);}
 }
});
test('多字节UTF8按字节限制，完整分片解码不破坏中文错误原因',async()=>{
 setup();const bytes=encode('{"error":{"message":"模型不存在"}}');makeResponse=()=>response([bytes.slice(0,21),bytes.slice(21)]);const result=await call();assert.equal(result.model,'primary');
 setup();makeResponse=()=>response([encode('model_not_found'+'中'.repeat(3000))]);await assert.rejects(call(),e=>e.errorResponseIncomplete===true);assert.equal(requests.length,1);
});
test('错误正文传输AbortError不吞成API429升级，取消reader不等待永久cancel',async()=>{
 setup();makeResponse=()=>new Response(new ReadableStream({pull(s){reads++;s.error(abortError());},cancel(){cancels++;return new Promise(()=>{});}}, {highWaterMark:0}),{status:429,headers:{'retry-after':'0'}});
 let caught;try{await call();}catch(e){caught=e;}assert.ok(caught);assert.match(caught.message,/TRANSPORT_NETWORK/);assert.equal(requests.length,1);assert.equal(classifyProviderFailure(caught).kind,'network');assert.equal(caught.errorResponseStatus,429);assert.match(formatProviderFailureMessage(caught,'夹具供应商'),/已返回 HTTP 429/);assert.doesNotMatch(formatProviderFailureMessage(caught,'夹具供应商'),/尚未收到/);
});
test('真实signal取消中止永不完成的错误体读取，不触发升级且不记供应商失败',async()=>{
 setup();const c=new AbortController();makeResponse=()=>new Response(new ReadableStream({pull(){reads++;c.abort(Object.assign(new Error('explicit caller stop'),{name:'AbortError'}));return new Promise(()=>{});},cancel(){cancels++;return new Promise(()=>{});}}, {highWaterMark:0}),{status:429,headers:{'retry-after':'0'}});
 await assert.rejects(Promise.race([call({},c.signal),new Promise((_,r)=>setTimeout(()=>r(new Error('caller cancellation did not interrupt body reader')),1500))]),e=>e.name==='AbortError');assert.equal(requests.length,1);assert.equal(config.getFailureCount('qwen'),0);assert.equal(cancels,1);
});
test('HTTP错误无正文仍按完整已知状态处理，不使用text全量读取或缺失方法',async()=>{
 setup();makeResponse=()=>new Response(null,{status:401});await assert.rejects(call(),/API_401/);assert.equal(requests.length,1);
 setup();makeResponse=()=>{const r=response([encode('model_not_found')]);r.text=()=>{throw new Error('must not call response.text');};return r;};await call();assert.equal(requests.length,2);
});
test('连续零字节错误分片达到32次就停止读取，少量空片后仍完整解析',async()=>{
 setup();makeResponse=()=>new Response(new ReadableStream({pull(s){reads++;s.enqueue(new Uint8Array());},cancel(){cancels++;}}, {highWaterMark:0}),{status:404});
 await assert.rejects(call(),/空分片/);assert.equal(reads,32);assert.equal(cancels,1);assert.equal(requests.length,1);
 setup();makeResponse=()=>response([new Uint8Array(),new Uint8Array(),encode('model_not_found')]);const result=await call();assert.equal(result.model,'primary');assert.equal(requests.length,2);
});
test('已授权普通failover也不重试超限错误体，但读体网络错误保留原恢复政策',async()=>{
 setup();config.saveProviderOverride('deepseek',{enabled:true,models:['last']});config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:true,providerOrder:['qwen','deepseek'],modelOrder:{qwen:['cheap'],deepseek:['last']},advanced:{attemptsPerProvider:1}});
 makeResponse=()=>response([encode('x'.repeat(9000))],503);await assert.rejects(call({economyUpgrade:undefined}),e=>e.errorResponseIncomplete===true);assert.equal(requests.length,1);
 setup();config.saveProviderOverride('deepseek',{enabled:true,models:['last'],modelCapabilities:{last:{contextTokens:200000}}});config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:true,providerOrder:['qwen','deepseek'],modelOrder:{qwen:['cheap'],deepseek:['last']},advanced:{attemptsPerProvider:1}});
 makeResponse=()=>new Response(new ReadableStream({pull(s){s.error(abortError());}}),{status:503});const result=await call({economyUpgrade:undefined});assert.equal(result.providerId,'deepseek');assert.equal(requests.length,2);
});
