import assert from 'node:assert/strict';
import {test} from 'node:test';
const storage=new Map<string,string>();
Object.assign(globalThis,{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)},window:{__CODEGHOST_TEST__:true}});
const {streamChatDetailed}=await import('../api/chat');
const {saveProviderOverride}=await import('../api/providerConfig');
const {modelCacheRouteBinding,resolveModelCacheProfile,restoreCachePolicyAudit}=await import('../api/modelCachePolicy');
import {applyCacheTaskGuard} from '../api/cacheTaskRequest';
import {createCacheTaskQualityStore,type CacheTaskTracker} from '../api/cacheTaskQualityStore';
import {restoreCacheTaskState} from '../api/cacheTaskQuality';
import type {CacheTaskRoute} from '../api/cacheTaskQuality';
const model='quality-synthetic',route={providerId:'oneapi',apiModel:model,protocol:'responses' as const,endpoint:'https://relay.example/v1/responses'};
const pricing={inputPerMillion:1,outputPerMillion:2,currency:'CNY' as const};
const policy={enabled:true,profile:'openai-legacy' as const,namespace:crypto.randomUUID(),gatewayConfirmed:true,retentionApproved:true,writePricingApproved:true,
  routeBinding:await modelCacheRouteBinding(route,resolveModelCacheProfile(route,'openai-legacy')!,undefined,pricing)};
saveProviderOverride('oneapi',{enabled:true,baseUrl:'https://relay.example/v1',protocol:'responses',models:[model],pricing:{[model]:pricing},modelCapabilities:{[model]:{cachePolicy:policy}}});
let body:Record<string,unknown>={},calls=0;
globalThis.fetch=async(_url,init)=>{body=JSON.parse(String(init?.body));calls++;return new Response([
  {type:'response.output_text.delta',delta:'OK'},
  {type:'response.completed',response:{status:'completed',usage:{input_tokens:100,output_tokens:2,input_tokens_details:{cached_tokens:90}}}},
].map(v=>'data: '+JSON.stringify(v)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});};
const call=(tracker:CacheTaskTracker,maxAttempts=1)=>streamChatDetailed('oneapi',model,[{role:'system',content:'private fixture rules'},{role:'user',content:'private question'}],()=>{},undefined,[],
  'synthetic-quality-key',undefined,undefined,{singleProvider:true,skipHealthProbe:true,maxAttempts,logSessionId:'quality-fixture',cacheTaskTracker:tracker,
    localeEnhancement:{profile:'off',autoByProvider:true,stacks:[],glossaryOverrides:{}}});
test('任务验证退化或记录不可用时实际出站去掉附加缓存字段，正文／用量仍保留且不加请求',async()=>{
  for(const decision of ['task-validation','task-evidence','task-state-unavailable'] as const){
    policy.namespace=crypto.randomUUID();saveProviderOverride('oneapi',{modelCapabilities:{[model]:{cachePolicy:{...policy}}}});
    const seen:CacheTaskRoute[]=[];calls=0;
    const result=await call({id:crypto.randomUUID(),prepare:async input=>{seen.push(input);return decision;},finish:async()=>{}});
    assert.equal(calls,1);assert.equal(body.prompt_cache_key,undefined);assert.equal(result.text,'OK');
    assert.equal(result.usage.inputTokens,100);assert.equal(result.usage.cacheReadTokens,90);
    assert.equal(result.audit?.cachePolicy?.reason,'guard-'+decision);
    assert.equal(restoreCachePolicyAudit(result.audit?.cachePolicy)?.reason,'guard-'+decision);
    assert.equal(seen.length,1);assert(seen[0].applied);assert.equal(seen[0].cycleId,policy.namespace);
    assert(!JSON.stringify(seen).includes('private'));assert(!JSON.stringify(seen).includes('synthetic-quality-key'));
    assert(JSON.stringify(body).includes('private question'));
  }
});
test('样本收集中保持原缓存配置；默认请求仍能观察且不增加网络调用',async()=>{
  policy.namespace=crypto.randomUUID();saveProviderOverride('oneapi',{modelCapabilities:{[model]:{cachePolicy:{...policy}}}});
  calls=0;const seen:CacheTaskRoute[]=[];const tracker:CacheTaskTracker={id:crypto.randomUUID(),prepare:async input=>{seen.push(input);return 'collecting';},finish:async()=>{}};
  await call(tracker);assert.equal(calls,1);assert.equal(typeof body.prompt_cache_key,'string');assert.equal(seen[0].applied,true);
  saveProviderOverride('oneapi',{modelCapabilities:{[model]:{cachePolicy:{enabled:false}}}});
  await call(tracker);assert.equal(calls,2);assert.equal(body.prompt_cache_key,undefined);assert.equal(seen[1].applied,false);
  assert.equal(seen[0].inputDigest,seen[1].inputDigest);assert.equal(seen[0].recipeDigest,seen[1].recipeDigest);
});
test('显式对象和超摘要预算请求排除整项归因，同时保留已批准请求参数',async()=>{
  const seen:CacheTaskRoute[]=[],guardScope={routeDigest:'a'.repeat(64),recipeDigest:'b'.repeat(64)};
  const tracker:CacheTaskTracker={id:crypto.randomUUID(),prepare:async input=>{seen.push(input);return 'collecting';},finish:async()=>{}};
  const audit={revision:1 as const,state:'applied' as const,guardScope,cycleId:crypto.randomUUID(),parameters:['prompt_cache_key']};
  const explicitRequest={model,cachedContent:'cachedContents/synthetic',prompt_cache_key:'synthetic-key'};
  const explicitResult=await applyCacheTaskGuard({tracker,request:explicitRequest,pricing,result:{request:explicitRequest,audit}});
  assert.equal(seen[0].excluded,true);assert.equal(seen[0].applied,true);
  assert.equal(explicitResult.request.prompt_cache_key,'synthetic-key');assert.equal(explicitResult.audit.state,'applied');
  assert(!JSON.stringify(seen).includes('cachedContents/synthetic'));assert(!JSON.stringify(seen).includes('synthetic-key'));
  const oversizedRequest={payload:'x'.repeat(2*1024*1024+1)};
  const oversizedResult=await applyCacheTaskGuard({tracker,request:oversizedRequest,pricing,result:{
    request:{...oversizedRequest,prompt_cache_key:'oversize-controlled'},audit}});
  assert.equal(seen[1].excluded,true);assert.equal(seen[1].applied,true);assert.match(seen[1].inputDigest,/^[a-f0-9]{64}$/);
  assert.equal(oversizedResult.request.prompt_cache_key,'oversize-controlled');assert.equal(oversizedResult.audit.state,'applied');
  assert(!JSON.stringify(seen).includes('x'.repeat(64)));
});
test('参数拒绝后同任务退回默认必须标记混合，不能把最终通过归因于全程缓存实验',async()=>{
  policy.namespace=crypto.randomUUID();saveProviderOverride('oneapi',{modelCapabilities:{[model]:{cachePolicy:{...policy}}}});
  let raw:string|null=null;const quality=createCacheTaskQualityStore({read:async()=>raw,write:async(before,next)=>{if(raw!==before)return false;raw=next;return true;},now:Date.now,warn:()=>{}});
  const tracker=await quality.start('D:/fixture',{fingerprint:'a'.repeat(64),environmentFingerprint:'b'.repeat(64),runtimeId:'c'.repeat(64),files:1,scope:'non-ignored-workspace',capturedAt:Date.now()});assert(tracker);
  const original=globalThis.fetch;let count=0;
  globalThis.fetch=async(input,init)=>++count===1?new Response(JSON.stringify({error:{param:'prompt_cache_key',message:'synthetic unsupported'}}),{status:422}):original(input,init);
  try{const result=await call(tracker,2);assert.equal(result.text,'OK');assert.equal(count,2);
    const row=restoreCacheTaskState(raw).receipts[0];assert.equal(row.requests,2);assert.equal(row.mixed,true);
  }finally{globalThis.fetch=original;}
});
