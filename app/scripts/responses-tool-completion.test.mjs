import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'responses-completion-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const event=o=>'data: '+JSON.stringify(o)+'\n\n';
const item={type:'function_call',id:'fc_1',call_id:'call_1',name:'read_file'};
const added={type:'response.output_item.added',item};
const complete=output=>({type:'response.completed',response:{status:'completed',output}});
let frames,requests,cancels;
function setup(events){requests=cancels=0;frames=events.map(event);config.saveProviderOverride('qwen',{enabled:true,protocol:'responses',baseUrl:'https://responses-completion-fixture.invalid/v1',models:['first'],modelCapabilities:{first:{tools:true,contextTokens:200000}}});config.resetProviderFailure('qwen');config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:['qwen'],modelOrder:{qwen:['first']},advanced:{attemptsPerProvider:1}});}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=()=>streamChatDetailed('qwen','first',[{role:'user',content:'fixture'}],()=>{},undefined,[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}],'explicit-completion-fixture-key',undefined,undefined,{maxAttempts:1,requireDeclaredCapabilities:true,localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
const delta=text=>({type:'response.function_call_arguments.delta',item_id:'fc_1',delta:text});
const done=text=>({type:'response.function_call_arguments.done',item_id:'fc_1',arguments:text});
for(const [name,events] of [
 ['terminal-only arguments',[added,complete([{...item,arguments:'{"path":"a.ts"}'}])]],
 ['arguments done without deltas',[added,done('{"path":"a.ts"}'),complete([])]],
 ['terminal name preserves accumulated arguments',[{...added,item:{...item,name:''}},delta('{"path":"a.ts"}'),complete([item])]],
 ['done completes a partial delta',[added,delta('{"path":'),done('{"path":"a.ts"}'),complete([])]],
 ['added complete arguments',[{...added,item:{...item,arguments:'{"path":"a.ts"}'}},complete([])]],
 ['item done completes partial delta',[added,delta('{"path":'),{type:'response.output_item.done',item:{...item,arguments:'{"path":"a.ts"}'}},complete([])]],
 ['terminal completes partial delta',[added,delta('{"path":'),complete([{...item,arguments:'{"path":"a.ts"}'}])]],
 ['empty completion fields preserve deltas',[added,delta('{"path":"a.ts"}'),done(''),{type:'response.output_item.done',item:{...item,arguments:''}},complete([{...item,arguments:''}])]],
])test(name,async()=>{setup(events);const r=await call();console.log('EVIDENCE completion',name,JSON.stringify(r.toolCalls));assert.deepEqual(r.toolCalls,[{id:'call_1',name:'read_file',arguments:{path:'a.ts'}}]);assert.equal(requests,1);});
test('complete deltas plus repeated done/terminal do not duplicate arguments',async()=>{setup([added,delta('{"path":"a.ts"}'),done('{"path":"a.ts"}'),complete([{...item,arguments:'{"path":"a.ts"}'}])]);const r=await call();assert.deepEqual(r.toolCalls[0].arguments,{path:'a.ts'});assert.equal(r.toolCalls.length,1);});
test('terminal without arguments preserves malformed partial JSON rejection',async()=>{setup([added,delta('{"path":'),complete([item])]);await assert.rejects(call(),/STREAM_INVALID_TOOL_CALL/);assert.equal(requests,1);});
test('done oversized arguments obey per-call budget',async()=>{setup([added,done('{"x":"'+'x'.repeat(262144)+'"}'),complete([])]);await assert.rejects(call(),/STREAM_TOOL_CALL_TOO_LARGE/);assert.equal(requests,1);assert.equal(cancels,1);});
test('terminal oversized arguments obey per-call budget',async()=>{setup([added,complete([{...item,arguments:'{"x":"'+'x'.repeat(262144)+'"}'}])]);await assert.rejects(call(),/STREAM_TOOL_CALL_TOO_LARGE/);assert.equal(requests,1);assert.equal(cancels,1);});
test('done invalid JSON rejects rather than executes empty arguments',async()=>{setup([added,done('{'),complete([])]);await assert.rejects(call(),/STREAM_INVALID_TOOL_CALL/);assert.equal(requests,1);});
