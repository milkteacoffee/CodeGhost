import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'responses-terminal-text-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const message=(...text)=>({type:'message',role:'assistant',content:text.map(text=>({type:'output_text',text}))});
const complete=output=>({type:'response.completed',response:{status:'completed',output,usage:{input_tokens:12,output_tokens:7}}});
const delta=text=>({type:'response.output_text.delta',delta:text});
let frames,requests,cancels,updates,observer;
function setup(events){
 requests=cancels=0;updates=[];observer=undefined;frames=events.map(o=>'data: '+JSON.stringify(o)+'\n\n');
 config.saveProviderOverride('qwen',{enabled:true,protocol:'responses',baseUrl:'https://terminal-text-fixture.invalid/v1',models:['first'],modelCapabilities:{first:{tools:true,contextTokens:200000}}});
 config.resetProviderFailure('qwen');config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:['qwen'],modelOrder:{qwen:['first']},advanced:{attemptsPerProvider:1}});
}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=signal=>streamChatDetailed('qwen','first',[{role:'user',content:'terminal text fixture'}],text=>{updates.push(text);observer?.();},signal,[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}],'explicit-terminal-text-fixture-key',undefined,undefined,{maxAttempts:1,requireDeclaredCapabilities:true,localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
test('terminal-only assistant output reaches text, observer and usage',async()=>{
 setup([complete([message('仅最终正文')])]);const r=await call();assert.equal(r.text,'仅最终正文');assert.deepEqual(updates,['仅最终正文']);assert.equal(r.usage.inputTokens,12);assert.equal(r.usage.outputTokens,7);assert.equal(requests,1);
});
test('multiple messages and content parts preserve exact order without separators',async()=>{
 setup([complete([message('甲','🙂'),{type:'reasoning',summary:[{text:'not user output'}]},message('乙','\n尾')])]);const r=await call();assert.equal(r.text,'甲🙂乙\n尾');assert.equal(updates.at(-1),r.text);assert.equal(requests,1);
});
test('already streamed text remains authoritative and is not duplicated',async()=>{
 setup([delta('已'),delta('流式'),complete([message('已流式')])]);const r=await call();assert.equal(r.text,'已流式');assert.deepEqual(updates,['已','已流式']);
});
test('nonempty streamed text is not replaced with a conflicting terminal snapshot',async()=>{
 setup([delta('流式原文'),complete([message('不同最终文本')])]);const r=await call();assert.equal(r.text,'流式原文');assert.deepEqual(updates,['流式原文']);
});
test('empty text deltas still permit terminal fallback',async()=>{
 setup([delta(''),complete([message('最终')])]);assert.equal((await call()).text,'最终');assert.equal(requests,1);
});
test('tool calls coexist with terminal text and retain exact arguments',async()=>{
 setup([complete([message('正在读取'),{type:'function_call',id:'fc_1',call_id:'call_1',name:'read_file',arguments:'{"path":"a.ts"}'}])]);const r=await call();assert.equal(r.text,'正在读取');assert.deepEqual(r.toolCalls,[{id:'call_1',name:'read_file',arguments:{path:'a.ts'}}]);
});
test('non-output content is not interpreted as assistant text',async()=>{
 setup([complete([{type:'message',content:[{type:'refusal',refusal:'denied'},{type:'input_text',text:'not output'},{type:'output_text',text:42}]}])]);await assert.rejects(call(),/STREAM_EMPTY_RESPONSE/);assert.equal(requests,1);assert.deepEqual(updates,[]);
});
test('malformed terminal message content does not discard valid assistant parts',async()=>{
 for(const content of [{type:'output_text',text:'not an array'},42,true,'not an array',null]){
  setup([complete([message('甲'),{type:'message',role:'assistant',content},message('🙂尾')])]);
  const r=await call();assert.equal(r.text,'甲🙂尾');assert.deepEqual(updates,['甲🙂尾']);assert.equal(requests,1);
 }
});
test('malformed content alone is an empty stream failure rather than a TypeError',async()=>{
 for(const content of [{type:'output_text',text:'not public'},42,true,'not public',null]){
  setup([complete([{type:'message',role:'assistant',content}])]);
  await assert.rejects(call(),/STREAM_EMPTY_RESPONSE/);assert.equal(requests,1);assert.deepEqual(updates,[]);
 }
});
test('malformed message does not hide public reasoning or a completed tool call',async()=>{
 setup([complete([{type:'message',content:{}},{type:'reasoning',summary:[{type:'summary_text',text:'公开思考'}]},{type:'function_call',id:'fc_1',call_id:'call_1',name:'read_file',arguments:'{"path":"a.ts"}'}])]);
 const r=await call();assert.equal(r.text,'');assert.equal(r.thinking,'公开思考');assert.deepEqual(r.toolCalls,[{id:'call_1',name:'read_file',arguments:{path:'a.ts'}}]);assert.equal(requests,1);
});
test('malformed terminal output containers preserve streamed text and empty response classification',async()=>{
 for(const output of [{type:'message',content:[]},42,true,'not an array',null]){
  setup([complete(output)]);await assert.rejects(call(),/STREAM_EMPTY_RESPONSE/);assert.equal(requests,1);
  setup([delta('已流正文'),complete(output)]);const r=await call();assert.equal(r.text,'已流正文');assert.deepEqual(updates,['已流正文']);assert.equal(requests,1);
 }
});
test('failed terminal carrying output is rejected before any fallback notification',async()=>{
 setup([{type:'response.failed',response:{status:'failed',error:{message:'terminal failure'},output:[message('not success')]}}]);await assert.rejects(call(),/STREAM_PROVIDER_ERROR/);assert.deepEqual(updates,[]);assert.equal(requests,1);assert.equal(cancels,1);
});
test('incomplete output remains incomplete with or without final text',async()=>{
 setup([{type:'response.incomplete',response:{status:'incomplete',output:[message('truncated')]}}]);await assert.rejects(call(),/STREAM_OUTPUT_INCOMPLETE/);assert.equal(requests,1);assert.deepEqual(updates,[]);
});
test('completed event with incomplete status cannot backfill success',async()=>{
 setup([{type:'response.completed',response:{status:'incomplete',output:[message('truncated')]}}]);await assert.rejects(call(),/STREAM_OUTPUT_INCOMPLETE/);assert.deepEqual(updates,[]);
});
test('terminal fallback observer errors remain local and cancel the reader',async()=>{
 setup([complete([message('body')])]);observer=()=>{throw Error('local terminal observer failed');};await assert.rejects(call(),/local terminal observer failed/);assert.equal(requests,1);assert.equal(cancels,1);
});
test('terminal text obeys existing SSE budget and does not replay',async()=>{
 setup([complete([message('x'.repeat(1048576))])]);await assert.rejects(call(),/STREAM_/);assert.equal(requests,1);assert.equal(cancels,1);assert.deepEqual(updates,[]);
});
