import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'responses-failed-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const {createPersistentKvFixture}=await import('../src/__tests__/persistent-kv-fixture.ts');
const original=window.__TAURI_INTERNALS__.invoke;
const invoke=createPersistentKvFixture(async(c,a)=>c==='get_api_key'?'explicit-responses-failed-key':original(c,a),new Map());
window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
const event=o=>'data: '+JSON.stringify(o)+'\n\n';let requests,pulls,cancels,frames;
function setup(){requests=pulls=cancels=0;config.saveProviderOverride('qwen',{enabled:true,protocol:'responses',baseUrl:'https://responses-failed-fixture.invalid/v1',models:['first','second'],modelCapabilities:{first:{tools:true,contextTokens:200000},second:{tools:true,contextTokens:200000}}});config.saveProviderOverride('deepseek',{enabled:true,models:['last']});config.resetProviderFailure('qwen');config.resetProviderFailure('deepseek');config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:true,providerOrder:['qwen','deepseek'],modelOrder:{qwen:['first'],deepseek:['last']},advanced:{attemptsPerProvider:1}});}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){pulls++;if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=()=>streamChatDetailed('qwen','first',[{role:'user',content:'fixture'}],()=>{},undefined,[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}],'explicit-responses-failed-key',undefined,undefined,{maxAttempts:1,requireDeclaredCapabilities:true,economyUpgrade:{from:{providerId:'qwen',model:'first'},to:{providerId:'qwen',model:'second'}},localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
const fragments={text:[{type:'response.output_text.delta',delta:'partial text'}],thinking:[{type:'response.reasoning_summary_text.delta',delta:'partial thought'}],tool:[{type:'response.output_item.added',item:{type:'function_call',id:'tool-0',call_id:'call-0',name:'read_file'}},{type:'response.function_call_arguments.delta',item_id:'tool-0',delta:'{"path":"source.txt"}'}]};
for(const [kind,initial] of Object.entries(fragments)){
 test(`response.failed after ${kind} rejects without replay or upgrade`,async()=>{setup();frames=initial.map(event).concat(event({type:'response.failed',response:{status:'failed',error:{code:'server_error',message:'explicit failed fixture'},usage:{input_tokens:11,output_tokens:7}}}),event({type:'response.completed',response:{status:'completed'}}));let caught,result;try{result=await call();}catch(e){caught=e;}console.log(`EVIDENCE responses-failed ${kind}:requests=${requests},pulls=${pulls},cancels=${cancels},returned=${Boolean(result)},error=${caught?.message}`);assert.ok(caught);assert.match(caught.message,/STREAM_PROVIDER_ERROR: explicit failed fixture/);assert.equal(requests,1);assert.equal(pulls,initial.length+1);assert.equal(cancels,1);assert.equal(result,undefined);});
}
test('failed without nested message preserves code or stable fallback',async()=>{for(const [error,expected] of [[{code:'explicit_failure_code'},'explicit_failure_code'],[null,'供应商流式错误']]){setup();frames=[event({type:'response.failed',response:{status:'failed',error}})];await assert.rejects(call(),e=>e.message==='STREAM_PROVIDER_ERROR: '+expected);assert.equal(requests,1);}});
test('failed status on completed event still rejects pending tool calls',async()=>{setup();frames=fragments.tool.map(event).concat(event({type:'response.completed',response:{status:'failed',error:{message:'status failed fixture'},output:[{type:'function_call',id:'tool-1',call_id:'call-1',name:'read_file',arguments:'{}'}]}}));await assert.rejects(call(),/STREAM_PROVIDER_ERROR: status failed fixture/);assert.equal(requests,1);assert.equal(cancels,1);});
test('response.failed EOF tail remains failure',async()=>{setup();frames=[event(fragments.text[0]),'data: '+JSON.stringify({type:'response.failed',response:{status:'failed',error:{message:'tail failed fixture'}}})];await assert.rejects(call(),/STREAM_PROVIDER_ERROR: tail failed fixture/);assert.equal(requests,1);});
test('completed retains successful body thinking tools and usage without DONE',async()=>{setup();frames=[...fragments.text,...fragments.thinking,...fragments.tool,{type:'response.completed',response:{status:'completed',usage:{input_tokens:11,output_tokens:7}}}].map(event);const r=await call();assert.equal(r.text,'partial text');assert.equal(r.thinking,'partial thought');assert.equal(r.toolCalls.length,1);assert.deepEqual(r.toolCalls[0].arguments,{path:'source.txt'});assert.deepEqual(r.usage,{inputTokens:11,outputTokens:7});assert.equal(requests,1);});
test('incomplete remains rejected after partial content',async()=>{setup();frames=[event(fragments.text[0]),event({type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}})];await assert.rejects(call(),/STREAM_OUTPUT_INCOMPLETE/);assert.equal(requests,1);});
for(const terminalType of ['response.incomplete','response.completed']){
 for(const [kind,initial,output] of [
  ['missing name',[],[{type:'function_call',id:'fc-1',call_id:'call-1',arguments:'{"path":"source.txt"}'}]],
  ['invalid arguments',[],[{type:'function_call',id:'fc-1',call_id:'call-1',name:'read_file',arguments:'{"path":'}]],
  ['oversized terminal arguments',[],[{type:'function_call',id:'fc-1',call_id:'call-1',name:'read_file',arguments:'x'.repeat(262145)}]],
  ['streamed partial arguments',[fragments.tool[0],{type:'response.function_call_arguments.delta',item_id:'tool-0',delta:'{"path":'}],[]],
  ['complete tool snapshot',[],[{type:'function_call',id:'fc-1',call_id:'call-1',name:'read_file',arguments:'{"path":"source.txt"}'}]],
 ])test(`${terminalType} with ${kind} preserves incomplete failure without replay`,async()=>{
  setup();frames=[...initial,{type:terminalType,response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output}},{type:'response.completed',response:{status:'completed',output:[]}}].map(event);
  await assert.rejects(call(),e=>e.message==='STREAM_OUTPUT_INCOMPLETE');assert.equal(requests,1);assert.equal(cancels,1);assert.equal(pulls,initial.length+1);
 });
}
