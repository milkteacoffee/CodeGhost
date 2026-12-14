import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'anthropic-tool-input-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const {createPersistentKvFixture}=await import('../src/__tests__/persistent-kv-fixture.ts');
const original=window.__TAURI_INTERNALS__.invoke;
const invoke=createPersistentKvFixture(async(c,a)=>c==='get_api_key'?'explicit-tool-input-key':original(c,a),new Map());
window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
const event=o=>'data: '+JSON.stringify(o)+'\n\n';
const delta=text=>({type:'content_block_delta',index:0,delta:{type:'text_delta',text}});
const finish={type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:3}};
const stop={type:'message_stop'};
const toolStart=input=>({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'read',name:'read_file',input}});
const toolMissing=()=>({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'read',name:'read_file'}});
const toolDelta=partial_json=>({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json}});
let frames,requests,pulls,cancels,observed,thoughts;
function setup(events){
 requests=pulls=cancels=0;observed=[];thoughts=[];frames=events.map(event);
 const modelCapabilities={first:{tools:true,contextTokens:200000},second:{tools:true,contextTokens:200000}};
 config.saveProviderOverride('qwen',{enabled:true,protocol:'anthropic',baseUrl:'https://tool-input-fixture.invalid/v1',models:['first','second'],modelCapabilities});
 config.saveProviderOverride('deepseek',{enabled:true,models:['last'],modelCapabilities:{last:{tools:true,contextTokens:200000}}});
 config.resetProviderFailure('qwen');config.resetProviderFailure('deepseek');
 config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:true,providerOrder:['qwen','deepseek'],modelOrder:{qwen:['first'],deepseek:['last']},advanced:{attemptsPerProvider:1}});
}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){pulls++;if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=upgrade=>streamChatDetailed('qwen','first',[{role:'user',content:'fixture'}],s=>observed.push(s),undefined,[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}],'explicit-tool-input-key',s=>thoughts.push(s),undefined,{maxAttempts:3,requireDeclaredCapabilities:true,...(upgrade?{economyUpgrade:{from:{providerId:'qwen',model:'first'},to:{providerId:'qwen',model:'second'}}}:{}),localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});

// 负控制：Anthropic content_block_start 的 tool_use.input 只允许对象（或 undefined/null）。
// 数字/布尔/空串/数组等真值（或非对象）必须在携带该帧的当下立即失败，后续补参数不得掩盖。
const malformed=[
 ['false',false],
 ['true',true],
 ['zero',0],
 ['number',42],
 ['empty-string',''],
 ['string-object','{}'],
 ['empty-array',[]],
 ['array-of-object',[{path:'a'}]],
];
for(const [label,input] of malformed)for(const upgrade of [false,true])test(`malformed initial tool_use input ${label}, upgrade=${upgrade} rejects at its own frame`,async()=>{
 setup([delta('prefix'),toolStart(input),delta('unread'),toolDelta('{"path":"supplement.txt"}'),stop]);
 let caught;try{await call(upgrade);}catch(e){caught=e;}
 console.log(`EVIDENCE tool-input ${label} upgrade=${upgrade}: error=${caught?.message},requests=${requests},pulls=${pulls},cancels=${cancels},observed=${JSON.stringify(observed)}`);
 assert.match(caught?.message??'',/STREAM_INVALID_TOOL_CALL: Anthropic 工具初始参数必须是对象/);
 assert.equal(requests,1);assert.equal(pulls,2);assert.equal(cancels,1);
 assert.deepEqual(observed,['prefix']);assert.deepEqual(thoughts,[]);
});

// 正控制：合法初始对象保留、空对象等价无参、以及空对象/null/缺失都能继续接收 json fragment。
test('object initial tool_use input is preserved as arguments',async()=>{
 setup([toolStart({path:'a'}),{...finish,delta:{stop_reason:'tool_use'}},stop]);
 const r=await call(true);
 console.log(`EVIDENCE tool-input object-preserved: toolCalls=${JSON.stringify(r.toolCalls)},requests=${requests},pulls=${pulls}`);
 assert.equal(r.toolCalls.length,1);assert.equal(r.toolCalls[0].name,'read_file');assert.deepEqual(r.toolCalls[0].arguments,{path:'a'});assert.equal(requests,1);
});
test('empty object initial tool_use input keeps empty arguments',async()=>{
 setup([toolStart({}),{...finish,delta:{stop_reason:'tool_use'}},stop]);
 const r=await call(true);assert.equal(r.toolCalls.length,1);assert.deepEqual(r.toolCalls[0].arguments,{});assert.equal(requests,1);
});
test('empty object initial input still accepts a later json fragment',async()=>{
 setup([toolStart({}),toolDelta('{"path":"source.txt"}'),{...finish,delta:{stop_reason:'tool_use'}},stop]);
 const r=await call(true);assert.equal(r.toolCalls.length,1);assert.deepEqual(r.toolCalls[0].arguments,{path:'source.txt'});assert.equal(requests,1);
});
test('null initial input still accepts a later json fragment',async()=>{
 setup([toolStart(null),toolDelta('{"path":"source.txt"}'),{...finish,delta:{stop_reason:'tool_use'}},stop]);
 const r=await call(true);assert.equal(r.toolCalls.length,1);assert.deepEqual(r.toolCalls[0].arguments,{path:'source.txt'});assert.equal(requests,1);
});
test('missing initial input still accepts a later json fragment',async()=>{
 setup([toolMissing(),toolDelta('{"path":"source.txt"}'),{...finish,delta:{stop_reason:'tool_use'}},stop]);
 const r=await call(true);assert.equal(r.toolCalls.length,1);assert.deepEqual(r.toolCalls[0].arguments,{path:'source.txt'});assert.equal(requests,1);
});

// 结束原因优先级高于工具初始参数校验：已结束后收到的畸形 tool_use 仍报 STREAM_OUTPUT_AFTER_FINISH。
test('malformed tool_use after stop_reason still reports STREAM_OUTPUT_AFTER_FINISH',async()=>{
 setup([delta('complete'),finish,toolStart(42),delta('unread'),stop]);
 let caught;try{await call(true);}catch(e){caught=e;}
 console.log(`EVIDENCE tool-input after-finish-malformed: error=${caught?.message},requests=${requests},pulls=${pulls},cancels=${cancels},observed=${JSON.stringify(observed)}`);
 assert.match(caught?.message??'',/STREAM_OUTPUT_AFTER_FINISH/);
 assert.equal(requests,1);assert.equal(pulls,3);assert.equal(cancels,1);assert.deepEqual(observed,['complete']);assert.deepEqual(thoughts,[]);
});

// 供应商错误诊断不被工具聚合路径吞掉。
test('provider error diagnosis survives a pending tool call',async()=>{
 setup([toolStart({path:'a'}),{type:'error',error:{message:'explicit provider failure'}},stop]);
 let caught;try{await call(true);}catch(e){caught=e;}
 console.log(`EVIDENCE tool-input provider-error: error=${caught?.message},requests=${requests},pulls=${pulls}`);
 assert.match(caught?.message??'',/STREAM_PROVIDER_ERROR: explicit provider failure/);assert.equal(requests,1);
});
