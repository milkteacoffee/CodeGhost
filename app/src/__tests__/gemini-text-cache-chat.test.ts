import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {ChatMessage} from '../api/chat';
import type {ContextUsage} from '../api/contextUsage';
import type {GeminiCacheObject} from '../api/geminiCacheState';
import {createPersistentKvFixture} from './persistent-kv-fixture';

const disk=new Map<string,string>(),storage=new Map<string,string>();
Object.assign(globalThis,{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)},
  window:{__CODEGHOST_TEST__:true,dispatchEvent:()=>true,__TAURI_INTERNALS__:{invoke:createPersistentKvFixture(async(command)=>{
    if(command==='get_api_key')return 'synthetic-cache-key';throw new Error('unexpected fixture IPC '+command);
  },disk)}}});
const {streamChatDetailed,streamUnsavedConfigurationProbe}=await import('../api/chat');
const {saveProviderOverride}=await import('../api/providerConfig');
const {persistentStorage,flushPersistentKv}=await import('../api/persistentKv');
const {GEMINI_CACHE_KEY,geminiCacheRoute}=await import('../api/geminiCacheState');
const {geminiTextCacheEndpoint}=await import('../api/geminiCacheRoutes');
const {geminiRequestTemplate,geminiTemplateDigest}=await import('../api/geminiCacheTemplate');
const {recentGeminiTextTemplate}=await import('../api/geminiTextTemplates');
const {estimateUsageReservation}=await import('../api/usageReservationPolicy');
const {reserveUsageRequest}=await import('../api/usageReservations');
const {restoreRequestAudit}=await import('../api/requestAudit');
const {validContextUsage}=await import('../api/contextUsage');
const {saveGlobalUsageBudget}=await import('../api/usageBudget');
const {verificationDigest}=await import('../api/verificationIdentity');
const model='gemini-2.5-flash',providerId='gemini',baseUrl='https://generativelanguage.googleapis.com/v1beta',apiKey='synthetic-cache-key';
saveProviderOverride(providerId,{enabled:true,protocol:'gemini',baseUrl,models:[model],pricing:{[model]:{currency:'CNY',inputPerMillion:0,outputPerMillion:0}}});
const endpoint=geminiTextCacheEndpoint(providerId)!,route=geminiCacheRoute(endpoint,model),id=crypto.randomUUID();
const messages:ChatMessage[]=[{role:'system',content:'synthetic system instructions'},{role:'user',content:'live user request'}];
const tool={name:'read_file',description:'synthetic read',inputSchema:{type:'object',properties:{path:{type:'string'}}}};
const requests:Record<string,any>[]=[];let usage:Record<string,number>|undefined={promptTokenCount:2100,candidatesTokenCount:5,cachedContentTokenCount:2048};
let parts:unknown[]=[{text:'synthetic answer'}];
globalThis.fetch=async(_input,init)=>{
  requests.push(JSON.parse(String(init?.body)));
  return new Response('data: '+JSON.stringify({candidates:[{index:0,content:{role:'model',parts},finishReason:'STOP'}],...(usage?{usageMetadata:usage}:{})})+'\n\n',
    {headers:{'content-type':'text/event-stream'}});
};
const base={singleProvider:true,maxAttempts:1,skipHealthProbe:true,localeEnhancement:{profile:'off' as const,autoByProvider:true,stacks:[],glossaryOverrides:{}},logSessionId:'synthetic-cache'};
const run=(input=messages,options:Partial<NonNullable<Parameters<typeof streamChatDetailed>[9]>>={},signal?:AbortSignal)=>
  streamChatDetailed(providerId,model,input,()=>{},signal,[tool],apiKey,undefined,undefined,{...base,...options});
let row:GeminiCacheObject;
async function bind(change:Partial<GeminiCacheObject>={}){
  persistentStorage.setItem(GEMINI_CACHE_KEY,JSON.stringify({revision:1,objects:[{...row,...change}]}));await flushPersistentKv();
}

test('真实发送链仅引用显式对象，系统／函数不重复发送，原生函数签名仍回传',async()=>{
  await run();const template=geminiRequestTemplate(requests[0]);
  assert.deepEqual(recentGeminiTextTemplate(endpoint,model),template);
  row={id,routeDigest:route.routeDigest,endpointId:endpoint.id,providerId,model,displayName:'codeghost-'+id,prefixDigest:verificationDigest('private cached prefix'),
    templateDigest:geminiTemplateDigest(template),tokens:2048,createdAt:Date.now(),expiresAt:Date.now()+300000,name:'cachedContents/fixture',state:'active',bound:true};
  await bind();requests.length=0;let context:ContextUsage|undefined;
  parts=[{functionCall:{id:'native-cache-call',name:'read_file',args:{path:'sample.ts'}},thoughtSignature:'opaque-cache-signature'}];
  const first=await run(messages,{onContextUsage:value=>{context=value;}});
  assert.equal(requests.length,1);assert.equal(requests[0].cachedContent,row.name);
  for(const k of ['systemInstruction','tools','toolConfig'])assert.equal(requests[0][k],undefined);
  assert.equal(requests[0].contents[0].parts[0].text,'live user request');assert.equal(first.toolCalls.length,1);
  assert.equal(context?.cachedInputReservation,2048);assert(context!.categories.other>=2048);assert(validContextUsage(context));
  assert.equal(first.usage.inputTokens,2100);assert.equal(first.usage.cacheReadTokens,2048);
  const audit=restoreRequestAudit(first.audit)!;assert.equal(audit.explicitCache?.reservedInputTokens,2048);assert.equal(audit.explicitCache?.objectDigest.length,64);
  assert(!JSON.stringify(audit).includes(row.name!));assert(!JSON.stringify(audit).includes('synthetic system'));assert(!JSON.stringify(audit).includes(apiKey));
  const next:ChatMessage[]=[...messages,{role:'assistant',content:first.text,reasoningReplay:first.reasoningReplay,toolExchange:[{call:first.toolCalls[0],content:'file content'}]}];
  parts=[{text:'complete'}];const second=await run(next);assert.equal(second.text,'complete');
  assert.equal(requests[1].contents[1].parts[0].thoughtSignature,'opaque-cache-signature');
  assert.equal(requests[1].contents[2].parts[0].functionResponse.id,'native-cache-call');
});

test('实际主模型在有限额度下预占完整缓存输入，不发送超预算请求',async()=>{
  const pricing={currency:'CNY' as const,inputPerMillion:1,outputPerMillion:0,cacheReadPerMillion:0};
  saveProviderOverride(providerId,{enabled:true,protocol:'gemini',baseUrl,models:[model],pricing:{[model]:pricing},modelCapabilities:{[model]:{maxOutputTokens:64}}});
  const plain=estimateUsageReservation(messages,[tool],pricing,64).amount;
  await saveGlobalUsageBudget(String(plain+0.001024),'');await bind();
  requests.length=0;parts=[{text:'synthetic answer'}];usage={promptTokenCount:2100,candidatesTokenCount:5,cachedContentTokenCount:2048};
  try{
    await assert.rejects(run(),/预算已达上限/);assert.equal(requests.length,0);
    await bind({bound:false});usage={promptTokenCount:10,candidatesTokenCount:5};
    const result=await run();assert.equal(result.text,'synthetic answer');assert.equal(requests.length,1);
  }finally{await saveGlobalUsageBudget('','');}
});

test('模板或期限不符在模型请求前拒绝，不删除指令／工具或转向其他路由',async()=>{
  for(const change of [{expiresAt:Date.now()+1000},{tokens:2000001},{templateDigest:verificationDigest('changed')}]){
    await bind(change);const count=requests.length;await assert.rejects(run(),/GEMINI_CACHE/);assert.equal(requests.length,count);
  }
  await bind();const count=requests.length;
  await assert.rejects(run([{role:'system',content:'changed system'},{role:'user',content:'live'}]),/GEMINI_CACHE_TEMPLATE_MISMATCH/);
  assert.equal(requests.length,count);
});

test('预约后绑定变化和取消均不发送；缓存对象不能按零输入绕过上下文限额',async()=>{
  await bind();let count=requests.length;
  await assert.rejects(run(messages,{onRequest:()=>{persistentStorage.setItem(GEMINI_CACHE_KEY,JSON.stringify({revision:1,objects:[{...row,bound:false}]}));}}),/GEMINI_CACHE_BINDING_CHANGED/);
  assert.equal(requests.length,count);
  await bind();const stop=new AbortController();
  await assert.rejects(run(messages,{onRequest:()=>stop.abort(new DOMException('synthetic stop','AbortError'))},stop.signal));
  assert.equal(requests.length,count);
  await bind({tokens:200000});count=requests.length;
  await assert.rejects(run(messages,{maxContextTokens:16000}),/CONTEXT|上下文/);assert.equal(requests.length,count);
});

test('缓存回执矛盾明确失败且不自动付费重试；缺失回执保持未知与保守估算',async()=>{
  await bind();requests.length=0;usage={promptTokenCount:2100,candidatesTokenCount:5,cachedContentTokenCount:100};
  await assert.rejects(run(messages,{maxAttempts:4}),/STREAM_INVALID_USAGE/);assert.equal(requests.length,1);
  usage=undefined;const result=await run();assert.equal(result.usage.estimated,true);assert(result.usage.inputTokens>=2048);
  assert.equal(result.usage.cacheReadTokens,undefined);assert.equal(result.audit?.cache?.readTokens,undefined);
});

test('未保存配置探测不附加已绑定对象，不依赖原系统模板',async()=>{
  await bind({expiresAt:Date.now()-1});requests.length=0;usage={promptTokenCount:5,candidatesTokenCount:1};
  await streamUnsavedConfigurationProbe({providerId,protocol:'gemini',baseUrl,apiKey},model,[{role:'user',content:'probe'}],[]);
  assert.equal(requests.length,1);assert.equal(requests[0].cachedContent,undefined);
});

test('有限费用按完整对象Token保守预约，坏预留在无限额度下也拒绝',async()=>{
  const pricing={currency:'CNY' as const,inputPerMillion:2,outputPerMillion:3,cacheReadPerMillion:0.1};
  const a=estimateUsageReservation(messages,[tool],pricing,100),b=estimateUsageReservation(messages,[tool],pricing,100,2048);
  assert(Math.abs((b.amount-a.amount)-0.004096)<1e-8);
  for(const n of [-1,NaN,2000001])await assert.rejects(reserveUsageRequest({providerId,model,messages,tools:[tool],additionalInputTokens:n}),/缓存额外输入预留/);
  const raw={selectedProviderId:providerId,selectedModel:model,providerId,model,routeReason:'selected',outcome:'success',retryAttempt:0,
    explicitCache:{revision:1,provider:'gemini',objectDigest:'x'.repeat(64),reservedInputTokens:2048}};
  assert.equal(restoreRequestAudit(raw)?.explicitCache,undefined);
});

