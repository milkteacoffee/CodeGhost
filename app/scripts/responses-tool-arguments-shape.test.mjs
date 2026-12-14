import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'responses-argument-shape-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const event=o=>'data: '+JSON.stringify(o)+'\n\n';
const item=(argumentsValue)=>({type:'function_call',id:'fc_1',call_id:'call_1',name:'list_files',arguments:argumentsValue});
const added=value=>({type:'response.output_item.added',output_index:0,item:item(value)});
const completed=output=>({type:'response.completed',response:{status:'completed',output}});
let frames,requests,pulls,cancels;
function setup(events){
 requests=pulls=cancels=0;frames=events.map(event);
 config.saveProviderOverride('qwen',{enabled:true,protocol:'responses',baseUrl:'https://responses-shape.invalid/v1',models:['first','second'],modelCapabilities:{first:{tools:true,contextTokens:200000},second:{tools:true,contextTokens:200000}}});
 config.resetProviderFailure('qwen');config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:true,providerOrder:['qwen'],modelOrder:{qwen:['first']},advanced:{attemptsPerProvider:1}});
}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){pulls++;if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=()=>streamChatDetailed('qwen','first',[{role:'user',content:'fixture'}],()=>{},undefined,[{name:'list_files',description:'fixture',inputSchema:{type:'object'}}],'explicit-shape-fixture-key',undefined,undefined,{maxAttempts:3,requireDeclaredCapabilities:true,economyUpgrade:{from:{providerId:'qwen',model:'first'},to:{providerId:'qwen',model:'second'}},localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
const paths=[
 ['added',v=>[added(v),completed([])],1],
 ['item-done',v=>[added('{}'),{type:'response.output_item.done',output_index:0,item:item(v)},completed([])],2],
 ['arguments-delta',v=>[added('{}'),{type:'response.function_call_arguments.delta',item_id:'fc_1',delta:v},completed([])],2],
 ['arguments-done',v=>[added('{}'),{type:'response.function_call_arguments.done',item_id:'fc_1',arguments:v},completed([])],2],
 ['terminal',v=>[added('{}'),completed([item(v)])],2],
];
for(const [name,events,expectedPulls] of paths)for(const value of [42,false,{},[],{text:'{}'},['{}']])test(`${name} rejects non-string arguments ${JSON.stringify(value)} without replay`,async()=>{
 setup(events(value));let error;try{await call();}catch(e){error=e;}
 console.log(`EVIDENCE ${name} ${JSON.stringify(value)} error=${error?.message} requests=${requests} pulls=${pulls} cancels=${cancels}`);
 assert.match(error?.message??'',/STREAM_INVALID_TOOL_CALL/);assert.equal(requests,1);assert.equal(cancels,1);assert.equal(pulls,expectedPulls);
});
for(const value of [undefined,null,'','{}'])test(`empty compatible initial arguments ${String(value)} remain supported`,async()=>{
 setup([added(value),completed([])]);const r=await call();assert.deepEqual(r.toolCalls,[{id:'call_1',name:'list_files',arguments:{}}]);assert.equal(requests,1);
});
test('valid fragments and done snapshot retain exact arguments',async()=>{
 setup([added(''),{type:'response.function_call_arguments.delta',item_id:'fc_1',delta:'{"path":'},{type:'response.function_call_arguments.delta',item_id:'fc_1',delta:'"src"}'},{type:'response.function_call_arguments.done',item_id:'fc_1',arguments:'{"path":"src"}'},completed([item('{"path":"src"}')])]);
 const r=await call();assert.deepEqual(r.toolCalls,[{id:'call_1',name:'list_files',arguments:{path:'src'}}]);assert.equal(requests,1);
});
test('incomplete terminal preserves truncation diagnosis ahead of malformed arguments',async()=>{
 setup([added('{}'),{type:'response.incomplete',response:{status:'incomplete',output:[item(42)]}}]);await assert.rejects(call(),/STREAM_OUTPUT_INCOMPLETE/);assert.equal(requests,1);
});
test('failed terminal preserves provider diagnosis ahead of malformed arguments',async()=>{
 setup([added('{}'),{type:'response.failed',response:{status:'failed',error:{message:'fixture failure'},output:[item(42)]}}]);await assert.rejects(call(),/STREAM_PROVIDER_ERROR: fixture failure/);assert.equal(requests,1);
});
