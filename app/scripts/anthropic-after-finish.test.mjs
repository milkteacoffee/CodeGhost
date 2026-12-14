import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'anthropic-after-finish-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const {createPersistentKvFixture}=await import('../src/__tests__/persistent-kv-fixture.ts');
const original=window.__TAURI_INTERNALS__.invoke;
const invoke=createPersistentKvFixture(async(c,a)=>c==='get_api_key'?'explicit-after-finish-key':original(c,a),new Map());
window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
const event=o=>'data: '+JSON.stringify(o)+'\n\n';
const delta=text=>({type:'content_block_delta',index:0,delta:{type:'text_delta',text}});
const finish={type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:3}};
const stop={type:'message_stop'};
let frames,requests,pulls,cancels,observed,thoughts;
function setup(events){
 requests=pulls=cancels=0;observed=[];thoughts=[];frames=events.map(event);
 const modelCapabilities={first:{tools:true,contextTokens:200000},second:{tools:true,contextTokens:200000}};
 config.saveProviderOverride('qwen',{enabled:true,protocol:'anthropic',baseUrl:'https://after-finish-fixture.invalid/v1',models:['first','second'],modelCapabilities});
 config.saveProviderOverride('deepseek',{enabled:true,models:['last'],modelCapabilities:{last:{tools:true,contextTokens:200000}}});
 config.resetProviderFailure('qwen');config.resetProviderFailure('deepseek');
 config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:true,providerOrder:['qwen','deepseek'],modelOrder:{qwen:['first'],deepseek:['last']},advanced:{attemptsPerProvider:1}});
}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){pulls++;if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=upgrade=>streamChatDetailed('qwen','first',[{role:'user',content:'fixture'}],s=>observed.push(s),undefined,[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}],'explicit-after-finish-key',s=>thoughts.push(s),undefined,{maxAttempts:3,requireDeclaredCapabilities:true,...(upgrade?{economyUpgrade:{from:{providerId:'qwen',model:'first'},to:{providerId:'qwen',model:'second'}}}:{}),localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
const late=[
 ['text-start',{type:'content_block_start',index:1,content_block:{type:'text',text:'late'}}],
 ['thinking-start',{type:'content_block_start',index:1,content_block:{type:'thinking',thinking:'late'}}],
 ['tool-start',{type:'content_block_start',index:1,content_block:{type:'tool_use',id:'late',name:'read_file',input:{path:'source.txt'}}}],
 ['text-delta',delta('late')],
 ['thinking-delta',{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'late'}}],
 ['tool-delta',{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{}'}}],
];
for(const [name,frame] of late)for(const upgrade of [false,true])test(`reject ${name} after stop_reason, upgrade=${upgrade}`,async()=>{
 setup([delta('complete'),finish,frame,delta('unread'),stop]);let caught;try{await call(upgrade);}catch(e){caught=e;}
 console.log(`EVIDENCE ${name} upgrade=${upgrade}: error=${caught?.message},requests=${requests},pulls=${pulls},cancels=${cancels}`);
 assert.match(caught?.message??'',/STREAM_OUTPUT_AFTER_FINISH/);assert.equal(requests,1);assert.equal(pulls,3);assert.equal(cancels,1);assert.deepEqual(observed,['complete']);assert.deepEqual(thoughts,[]);
});
test('late tool delta cannot finish a pending call',async()=>{
 setup([{type:'content_block_start',index:0,content_block:{type:'tool_use',id:'read',name:'read_file',input:{}}},finish,{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"path":"source.txt"}'}},stop]);
 await assert.rejects(call(true),/STREAM_OUTPUT_AFTER_FINISH/);assert.equal(requests,1);assert.equal(pulls,3);
});
test('terminal usage and control tail preserve successful answer',async()=>{
 setup([{type:'message_start',message:{usage:{input_tokens:321}}},delta('complete'),finish,{type:'ping'},{type:'content_block_stop',index:0},{type:'message_delta',delta:{},usage:{output_tokens:42}},stop]);
 const r=await call(true);assert.equal(r.text,'complete');assert.equal(r.usage.inputTokens,321);assert.equal(r.usage.outputTokens,42);assert.equal(requests,1);assert.deepEqual(r.toolCalls,[]);
});
test('valid fragmented tool call before stop_reason retains arguments',async()=>{
 setup([{type:'content_block_start',index:0,content_block:{type:'tool_use',id:'read',name:'read_file',input:{}}},{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"path":"source.txt"}'}},{...finish,delta:{stop_reason:'tool_use'}},stop]);
 const r=await call(true);assert.equal(r.toolCalls.length,1);assert.deepEqual(r.toolCalls[0].arguments,{path:'source.txt'});assert.equal(requests,1);
});
test('max_tokens still reports incomplete before any later event',async()=>{
 setup([delta('partial'),{...finish,delta:{stop_reason:'max_tokens'}},delta('unread'),stop]);await assert.rejects(call(true),/STREAM_OUTPUT_INCOMPLETE/);assert.equal(pulls,2);assert.equal(requests,1);
});
test('provider error after stop_reason retains provider diagnosis',async()=>{
 setup([delta('partial'),finish,{type:'error',error:{message:'explicit provider failure'}},stop]);await assert.rejects(call(true),/STREAM_PROVIDER_ERROR: explicit provider failure/);assert.equal(requests,1);
});
