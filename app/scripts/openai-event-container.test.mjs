import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'openai-container-')),true);
window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const event=o=>'data: '+JSON.stringify(o)+'\n\n';
let frames,requests,pulls,cancels,observed;
function setup(payload){
 requests=pulls=cancels=0;observed=[];
 frames=[event({choices:[{delta:{content:'partial'}}]}),event(payload),event({choices:[{delta:{content:'unread'},finish_reason:'stop'}]}),'data: [DONE]\n\n'];
 config.saveProviderOverride('qwen',{enabled:true,protocol:'openai',baseUrl:'https://container.invalid/v1',models:['first','second'],modelCapabilities:{first:{tools:true,contextTokens:200000},second:{tools:true,contextTokens:200000}}});
 config.resetProviderFailure('qwen');config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:true,providerOrder:['qwen'],modelOrder:{qwen:['first']},advanced:{attemptsPerProvider:1}});
}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){pulls++;if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=()=>streamChatDetailed('qwen','first',[{role:'user',content:'fixture'}],s=>observed.push(s),undefined,[],'explicit-container-key',undefined,undefined,{maxAttempts:3,economyUpgrade:{from:{providerId:'qwen',model:'first'},to:{providerId:'qwen',model:'second'}},localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
for(const bad of [{},42,false,'text'])test(`reject choices ${JSON.stringify(bad)} after partial text`,async()=>{
 setup({choices:bad});let error;try{await call();}catch(e){error=e;}
 console.log(`EVIDENCE choices=${JSON.stringify(bad)} error=${error?.message} requests=${requests} pulls=${pulls} cancels=${cancels}`);
 assert.match(error?.message??'',/STREAM_INVALID_EVENT/);assert.equal(requests,1);assert.equal(pulls,2);assert.equal(cancels,1);assert.deepEqual(observed,['partial']);
});
for(const bad of [null,[],42,false,'text'])test(`reject choice ${JSON.stringify(bad)}`,async()=>{
 setup({choices:[bad]});await assert.rejects(call(),/STREAM_INVALID_EVENT/);assert.equal(requests,1);assert.equal(pulls,2);assert.equal(cancels,1);
});
for(const bad of [[],42,false,'text'])test(`reject delta ${JSON.stringify(bad)}`,async()=>{
 setup({choices:[{delta:bad}]});await assert.rejects(call(),/STREAM_INVALID_EVENT/);assert.equal(requests,1);assert.equal(pulls,2);assert.equal(cancels,1);
});
for(const payload of [{},{choices:null},{choices:[]},{choices:[{}]},{choices:[{delta:null}]},{choices:[{delta:{}}]}])test(`compatible placeholder ${JSON.stringify(payload)}`,async()=>{
 setup(payload);const r=await call();assert.equal(r.text,'partialunread');assert.equal(requests,1);
});
test('validate every choice before emitting first choice text',async()=>{
 setup({choices:[{delta:{content:'must not emit'}},42]});await assert.rejects(call(),/STREAM_INVALID_EVENT/);assert.deepEqual(observed,['partial']);assert.equal(pulls,2);
});
test('provider error retains priority over malformed choices',async()=>{
 setup({error:{message:'upstream rejected'},choices:42});await assert.rejects(call(),/STREAM_PROVIDER_ERROR: upstream rejected/);assert.equal(pulls,2);
});
