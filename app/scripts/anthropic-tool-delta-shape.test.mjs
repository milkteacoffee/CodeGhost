import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'anthropic-delta-shape-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const event=o=>'data: '+JSON.stringify(o)+'\n\n';
const start=input=>({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'call_1',name:'list_files',input}});
const delta=partial_json=>({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json}});
const end=[{type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:9}},{type:'message_stop'}];
let frames,requests,pulls,cancels;
function setup(events){
 requests=pulls=cancels=0;frames=events.map(event);
 config.saveProviderOverride('qwen',{enabled:true,protocol:'anthropic',baseUrl:'https://anthropic-delta.invalid/v1',models:['first','second'],modelCapabilities:{first:{tools:true,contextTokens:200000},second:{tools:true,contextTokens:200000}}});
 config.resetProviderFailure('qwen');config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:true,providerOrder:['qwen'],modelOrder:{qwen:['first']},advanced:{attemptsPerProvider:1}});
}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){pulls++;if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=()=>streamChatDetailed('qwen','first',[{role:'user',content:'fixture'}],()=>{},undefined,[{name:'list_files',description:'fixture',inputSchema:{type:'object'}}],'explicit-delta-fixture-key',undefined,undefined,{maxAttempts:3,requireDeclaredCapabilities:true,economyUpgrade:{from:{providerId:'qwen',model:'first'},to:{providerId:'qwen',model:'second'}},localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
for(const mode of ['empty','seeded','partial'])for(const bad of [42,false,{},[],{text:'{}'},['{}']])test(`${mode} rejects non-string partial_json ${JSON.stringify(bad)} before completion`,async()=>{
 const prefix=mode==='partial'?[delta('{"path":')]:[];
 setup([start(mode==='seeded'?{path:'src'}:{}),...prefix,delta(bad),...end]);let error;try{await call();}catch(e){error=e;}
 console.log(`EVIDENCE ${mode} ${JSON.stringify(bad)} error=${error?.message} requests=${requests} pulls=${pulls} cancels=${cancels}`);
 assert.match(error?.message??'',/STREAM_INVALID_TOOL_CALL/);assert.equal(requests,1);assert.equal(cancels,1);assert.equal(pulls,2+prefix.length);
});
for(const value of [undefined,null,''])test(`empty compatible partial_json ${String(value)} retains valid arguments`,async()=>{
 setup([start({path:'src'}),delta(value),...end]);const r=await call();assert.deepEqual(r.toolCalls,[{id:'call_1',name:'list_files',arguments:{path:'src'}}]);assert.equal(requests,1);assert.equal(r.usage.outputTokens,9);
});
test('valid split JSON with empty/null fragments preserves exact Unicode and argument identity',async()=>{
 setup([start({}),delta('{"path":'),delta(null),delta(''),delta('"源码/🌙"}'),...end]);const r=await call();assert.deepEqual(r.toolCalls,[{id:'call_1',name:'list_files',arguments:{path:'源码/🌙'}}]);assert.equal(requests,1);
});
test('empty object plus empty delta remains a legitimate empty argument object',async()=>{setup([start({}),delta(''),...end]);assert.deepEqual((await call()).toolCalls,[{id:'call_1',name:'list_files',arguments:{}}]);});
test('string with malformed JSON still fails JSON validation',async()=>{setup([start({}),delta('{bad'),...end]);await assert.rejects(call(),/STREAM_INVALID_TOOL_CALL/);assert.equal(requests,1);});
test('provider error has priority over malformed same-frame parameter',async()=>{setup([start({}),{...delta(42),error:{message:'fixture rejected'}}]);await assert.rejects(call(),/STREAM_PROVIDER_ERROR: fixture rejected/);assert.equal(requests,1);});
test('post-finish malformed delta retains output-after-finish diagnosis',async()=>{setup([start({}),end[0],delta(42),end[1]]);await assert.rejects(call(),/STREAM_OUTPUT_AFTER_FINISH/);assert.equal(requests,1);});
