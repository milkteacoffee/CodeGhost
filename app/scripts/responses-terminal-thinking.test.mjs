import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'responses-terminal-thinking-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const message=text=>({type:'message',role:'assistant',content:[{type:'output_text',text}]});
const reasoning=(...text)=>({type:'reasoning',summary:text.map(text=>({type:'summary_text',text}))});
const complete=output=>({type:'response.completed',response:{status:'completed',output,usage:{input_tokens:12,output_tokens:7}}});
let frames,requests,cancels,updates,thoughts,observer;
function setup(events){
 requests=cancels=0;updates=[];thoughts=[];observer=undefined;frames=events.map(o=>'data: '+JSON.stringify(o)+'\n\n');
 config.saveProviderOverride('qwen',{enabled:true,protocol:'responses',baseUrl:'https://terminal-thinking-fixture.invalid/v1',models:['first'],modelCapabilities:{first:{tools:true,contextTokens:200000}}});
 config.resetProviderFailure('qwen');config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:['qwen'],modelOrder:{qwen:['first']},advanced:{attemptsPerProvider:1}});
}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=()=>streamChatDetailed('qwen','first',[{role:'user',content:'terminal thinking fixture'}],text=>updates.push(text),undefined,[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}],'explicit-terminal-thinking-key',text=>{thoughts.push(text);observer?.();},undefined,{maxAttempts:1,requireDeclaredCapabilities:true,localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
test('terminal-only reasoning reaches result and thinking observer in exact output order',async()=>{
 setup([complete([reasoning('先','🙂'),message('答案'),reasoning('\n再分析')])]);const r=await call();assert.equal(r.thinking,'先🙂\n再分析');assert.deepEqual(thoughts,[r.thinking]);assert.equal(r.text,'答案');assert.deepEqual(updates,['答案']);assert.equal(r.usage.inputTokens,12);assert.equal(requests,1);
});
test('reasoning content accepts only public reasoning text parts',async()=>{
 setup([complete([{type:'reasoning',summary:[{type:'summary_text',text:'摘要'}],content:[{type:'reasoning_text',text:'分析'},{type:'output_text',text:'not reasoning'},{type:'reasoning_text',text:42}],encrypted_content:'secret'},message('答案')])]);assert.equal((await call()).thinking,'摘要分析');assert.deepEqual(thoughts,['摘要分析']);
});
test('streamed body still permits independent thinking fallback',async()=>{
 setup([{type:'response.output_text.delta',delta:'流式正文'},complete([reasoning('终态思考'),message('不同正文')])]);const r=await call();assert.equal(r.text,'流式正文');assert.equal(r.thinking,'终态思考');assert.deepEqual(updates,['流式正文']);
});
for(const type of ['response.reasoning_summary_text.delta','response.reasoning_text.delta'])test(type+' remains authoritative over repeated or conflicting snapshots',async()=>{
 setup([{type,delta:'已流式'},complete([reasoning('不同思考'),message('答案')])]);const r=await call();assert.equal(r.thinking,'已流式');assert.deepEqual(thoughts,['已流式']);assert.equal(r.text,'答案');
});
test('empty thinking delta permits fallback and a repeated terminal does not duplicate it',async()=>{
 const terminal=complete([reasoning('终态'),message('答案')]);setup([{type:'response.reasoning_text.delta',delta:''},terminal,terminal]);assert.equal((await call()).thinking,'终态');assert.deepEqual(thoughts,['终态']);
});
test('reasoning-only response is a nonempty successful response',async()=>{
 setup([complete([reasoning('只有分析')])]);const r=await call();assert.equal(r.text,'');assert.equal(r.thinking,'只有分析');assert.deepEqual(updates,[]);
});
test('function calls coexist with thinking without exposing arguments as thinking',async()=>{
 setup([complete([reasoning('准备读取'),{type:'function_call',id:'fc',call_id:'call',name:'read_file',arguments:'{"path":"a.ts"}'}])]);const r=await call();assert.equal(r.thinking,'准备读取');assert.deepEqual(r.toolCalls,[{id:'call',name:'read_file',arguments:{path:'a.ts'}}]);
});
test('unrecognized or encrypted content is never exposed as thinking',async()=>{
 setup([complete([{type:'reasoning',summary:[{type:'output_text',text:'not thinking'},{type:'summary_text',text:42}],content:[{type:'input_text',text:'input'}],encrypted_content:'secret'},message('答案')])]);assert.equal((await call()).thinking,'');assert.deepEqual(thoughts,[]);
});
for(const [type,status,error] of [['response.failed','failed','STREAM_PROVIDER_ERROR'],['response.incomplete','incomplete','STREAM_OUTPUT_INCOMPLETE'],['response.completed','incomplete','STREAM_OUTPUT_INCOMPLETE']])test(type+'/'+status+' rejects before thinking fallback',async()=>{
 setup([{type,response:{status,output:[reasoning('不应暴露'),message('截断')],...(status==='failed'?{error:{message:'terminal failure'}}:{})}}]);await assert.rejects(call(),new RegExp(error));assert.deepEqual(thoughts,[]);assert.deepEqual(updates,[]);assert.equal(requests,1);
});
test('malformed reasoning containers are ignored without replay or leaking content',async()=>{
 setup([complete([{type:'reasoning',summary:{type:'summary_text',text:'not an array'},content:'private'},reasoning('有效'),message('答案')])]);const r=await call();assert.equal(r.thinking,'有效');assert.equal(requests,1);assert.deepEqual(thoughts,['有效']);
});
test('terminal thinking observer errors remain local and cancel without replay',async()=>{
 setup([complete([reasoning('分析'),message('答案')])]);observer=()=>{throw Error('local terminal thinking observer failed');};await assert.rejects(call(),/local terminal thinking observer failed/);assert.equal(requests,1);assert.equal(cancels,1);
});
test('large terminal thinking obeys the existing SSE frame budget without notifications',async()=>{
 setup([complete([reasoning('x'.repeat(1048576))])]);await assert.rejects(call(),/STREAM_/);assert.equal(requests,1);assert.equal(cancels,1);assert.deepEqual(thoughts,[]);
});
