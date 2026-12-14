import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {createPersistentKvFixture} from './persistent-kv-fixture';
import type {CacheProfileId,CacheProtocol,CacheTtl} from '../api/modelCachePolicy';
import type {RequestObservation} from '../api/requestObservation';
const disk=new Map<string,string>(),storage=new Map<string,string>();
Object.assign(globalThis,{localStorage:{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)},
  window:{__CODEGHOST_TEST__:true,__TAURI_INTERNALS__:{invoke:createPersistentKvFixture(async()=>null,disk)}}});
const config=await import('../api/providerConfig');
const {streamChatDetailed}=await import('../api/chat');
const {modelCacheRouteBinding,resolveModelCacheProfile}=await import('../api/modelCachePolicy');
const {readCachePolicyCircuit,CACHE_POLICY_CIRCUIT_KEY}=await import('../api/cachePolicyCircuit');
const {TaskUsageBudget}=await import('../api/taskUsageBudget');
const {appendUsage,parseUsageLedger}=await import('../api/usageLedger');
const {clearEndpointHealth}=await import('../api/providerHealth');
const prices={inputPerMillion:2,outputPerMillion:6,cacheReadPerMillion:0.2,cacheWritePerMillion:3,multiplier:1,currency:'CNY' as const};
let sequence=0;
async function configured(protocol:CacheProtocol='responses',profile:CacheProfileId='openai-legacy',ttl?:CacheTtl){
  clearEndpointHealth('oneapi');
  const model='cache-policy-fixture-'+(++sequence),suffix=protocol==='openai'?'/chat/completions':protocol==='responses'?'/responses':'/messages';
  const route={providerId:'oneapi',apiModel:model,protocol,endpoint:'https://relay.example/v1'+suffix};
  const selected=resolveModelCacheProfile(route,profile)!;
  const policy={enabled:true,profile,ttl,namespace:crypto.randomUUID(),gatewayConfirmed:true,retentionApproved:true,writePricingApproved:true,
    routeBinding:await modelCacheRouteBinding(route,selected,ttl,prices)};
  config.saveProviderOverride('oneapi',{baseUrl:'https://relay.example/v1',protocol,enabled:true,models:[model],balance:100,pricing:{[model]:prices},modelCapabilities:{[model]:{cachePolicy:policy}}});
  return {model,policy};
}
function success(protocol:CacheProtocol,cached=70){
  const frames=protocol==='responses'?[{type:'response.output_text.delta',delta:'OK'},{type:'response.completed',response:{status:'completed',usage:{input_tokens:100,output_tokens:7,input_tokens_details:{cached_tokens:cached}}}}]
    :protocol==='anthropic'?[{type:'message_start',message:{usage:{input_tokens:30,cache_read_input_tokens:70}}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'OK'}},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:7}},{type:'message_stop'}]
    :[{choices:[{delta:{content:'OK'},finish_reason:'stop'}]},{usage:{prompt_tokens:100,completion_tokens:7,prompt_tokens_details:{cached_tokens:70}}}];
  return new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
}
function call(model:string,events:RequestObservation[]=[],maxAttempts=1,question='question',finiteBudget=true,sessionId?:string){
  return streamChatDetailed('oneapi',model,[{role:'system',content:'stable synthetic rules'},{role:'user',content:question}],()=>undefined,undefined,[],'synthetic-key',undefined,undefined,
    {singleProvider:true,maxAttempts,logSessionId:sessionId,...(finiteBudget?{taskUsageBudget:new TaskUsageBudget(100)}:{}),onRequestCompleted:event=>events.push(event),localeEnhancement:{profile:'off',autoByProvider:true,stacks:[],glossaryOverrides:{}}});
}
test('实际Responses出站使用持久稳定键，新问题不换键；审计与设置可恢复',async()=>{
  const {model}=await configured(),bodies:Record<string,unknown>[]=[];
  globalThis.fetch=async(_url,init)=>{bodies.push(JSON.parse(String(init?.body)));return success('responses');};
  const first=await call(model);await call(model,[],1,'different question');
  assert.match(String(bodies[0].prompt_cache_key),/^[a-f0-9]{64}$/);assert.equal(bodies[0].prompt_cache_key,bodies[1].prompt_cache_key);
  assert.equal(first.audit?.cachePolicy?.state,'applied');
  const saved=JSON.parse(disk.get('codeghost.provider-config.v1')!);assert.ok(JSON.stringify(saved).includes('routeBinding'));
});
test('实际Chat与Messages分别投影档案；原消息顺序保持',async()=>{
  for(const row of [{protocol:'openai' as const,profile:'openai-modern' as const,ttl:'30m' as const},{protocol:'anthropic' as const,profile:'anthropic-system' as const,ttl:'5m' as const}]){
    const {model}=await configured(row.protocol,row.profile,row.ttl);let body:Record<string,unknown>={};
    globalThis.fetch=async(_url,init)=>{body=JSON.parse(String(init?.body));return success(row.protocol);};
    const result=await call(model);assert.equal(result.audit?.cachePolicy?.state,'applied');
    if(row.protocol==='openai')assert.deepEqual(body.prompt_cache_options,{mode:'implicit',ttl:'30m'});
    else {assert.deepEqual(body.system,[{type:'text',text:'stable synthetic rules',cache_control:{type:'ephemeral',ttl:'5m'}}]);assert.equal(body.prompt_cache_options,undefined);}
  }
});

test('实际Responses显式断点出站和参数拒绝回退，系统指令原文可恢复',async()=>{
  const {model}=await configured('responses','openai-explicit','30m'),bodies:Record<string,unknown>[]=[],events:RequestObservation[]=[];
  globalThis.fetch=async(_url,init)=>{bodies.push(JSON.parse(String(init?.body)));return bodies.length===1
    ?new Response(JSON.stringify({error:{param:'instructions[0].content[0].prompt_cache_breakpoint',message:'synthetic unsupported'}}),{status:422}):success('responses');};
  const result=await call(model,events,2,'question',false);
  assert.equal(result.text,'OK');assert.equal(bodies.length,2);
  assert.deepEqual(bodies[0].prompt_cache_options,{mode:'explicit',ttl:'30m'});
  assert.equal(bodies[1].instructions,'stable synthetic rules');assert.equal(bodies[1].prompt_cache_options,undefined);
  assert.equal(events[0].audit?.cachePolicy?.circuitStatus,'stored');assert.equal(events[1].audit?.cachePolicy?.reason,'circuit-open');
});
test('实际运行时费率变化撤销旧绑定，保留正常模型请求',async()=>{
  const {model}=await configured();config.saveProviderOverride('oneapi',{pricing:{[model]:{...prices,inputPerMillion:3}}});
  let body:Record<string,unknown>={};globalThis.fetch=async(_url,init)=>{body=JSON.parse(String(init?.body));return success('responses');};
  const result=await call(model);assert.equal(body.prompt_cache_key,undefined);assert.equal(result.audit?.cachePolicy?.reason,'route-binding-changed');
});
test('400/422明确拒绝本次缓存参数，在原尝试预算内回退并保留两次费用审计',async()=>{
  for(const status of [400,422]){
    const {model,policy}=await configured(),bodies:Record<string,unknown>[]=[],events:RequestObservation[]=[];
    globalThis.fetch=async(_url,init)=>{bodies.push(JSON.parse(String(init?.body)));return bodies.length===1?new Response(JSON.stringify({error:{message:'synthetic unsupported option',param:'prompt_cache_key'}}),{status}):success('responses');};
    const result=await call(model,events,2,'question',false);assert.equal(bodies.length,2);assert.ok(bodies[0].prompt_cache_key);assert.equal(bodies[1].prompt_cache_key,undefined);
    assert.equal(result.text,'OK');assert.deepEqual(events.map(event=>event.outcome),['failure','success']);
    assert.equal(events[0].audit?.cachePolicy?.circuitStatus,'stored');assert.equal(events[1].audit?.cachePolicy?.reason,'circuit-open');
    assert.equal(await readCachePolicyCircuit(policy),'open');assert.ok(disk.get(CACHE_POLICY_CIRCUIT_KEY));
    let ledger=appendUsage({entries:[],expiredRequests:0,omittedRequests:0},events[0],'chat','synthetic-cache-policy',prices);
    ledger=appendUsage(ledger,events[1],'chat','synthetic-cache-policy',prices);
    const restored=parseUsageLedger(JSON.stringify(ledger));assert.equal(restored.entries[0].requests,2);
    assert.equal(restored.entries[0].failures,1);
    assert.equal(restored.budgetReceipts,undefined);
    const {recentRequestAuditView}=await import('../api/recentRequestAudits');
    const auditView=recentRequestAuditView(restored.requestAuditHistory);
    assert.equal(auditView.receipts.length,2);
    assert.deepEqual(auditView.receipts.map(row=>row.audit?.outcome),['success','failure']);
    assert.equal(auditView.receipts[0].audit?.pricing?.currency,'CNY');
    assert.equal(auditView.receipts[1].cost,0);assert.ok(auditView.receipts[1].uncertaintyUnits>0);
    const {restoreRequestAudit}=await import('../api/requestAudit');
    for(const event of events)assert.deepEqual(restoreRequestAudit(JSON.parse(JSON.stringify(event.audit)))?.cachePolicy,event.audit?.cachePolicy);
  }
});
test('有限额任务遇到失败费用未知时保持预算阻断，不额外发起回退请求',async()=>{
  const {model,policy}=await configured(),events:RequestObservation[]=[];let requests=0;
  globalThis.fetch=async()=>{requests++;return new Response(JSON.stringify({error:{param:'prompt_cache_key',message:'synthetic rejection'}}),{status:400});};
  await assert.rejects(()=>call(model,events,2),/USAGE_BUDGET_UNAVAILABLE/);assert.equal(requests,1);
  assert.equal(events[0].outcome,'failure');assert.equal(events[0].audit?.cachePolicy?.circuitStatus,'stored');
  assert.equal(await readCachePolicyCircuit(policy),'open');
});
test('maxAttempts=1不为缓存回退增加请求，失败证据保留',async()=>{
  const {model,policy}=await configured(),events:RequestObservation[]=[];let requests=0;
  globalThis.fetch=async()=>{requests++;return new Response(JSON.stringify({error:{param:'prompt_cache_key',message:'synthetic rejection'}}),{status:400});};
  await assert.rejects(()=>call(model,events,1),/API_400/);assert.equal(requests,1);assert.equal(events.length,1);
  assert.equal(await readCachePolicyCircuit(policy),'open');
});
test('401/429、无param及无关param不触发缓存暂停或重试',async()=>{
  for(const [status,param] of [[401,'prompt_cache_key'],[429,'prompt_cache_key'],[400,undefined],[422,'messages']] as const){
    const {model,policy}=await configured();let requests=0;
    globalThis.fetch=async()=>{requests++;return new Response(JSON.stringify({error:{param,message:'synthetic error'}}),{status});};
    await assert.rejects(()=>call(model),new RegExp('API_'+status));assert.equal(requests,1);assert.equal(await readCachePolicyCircuit(policy),'closed');
  }
});

test('实际三个协议的工具目录字节与同一目标预算一致，未授权目录不复活',async()=>{
  const {measureContextUsage}=await import('../api/contextUsage');
  const tools=[{name:'read_fixture',description:'合成只读',inputSchema:{type:'object',properties:{path:{type:'string'}}}},
    {name:'mcp_fixture',description:'合成MCP',inputSchema:{type:'object',properties:{query:{type:'string'}}}}];
  for(const protocol of ['openai','responses','anthropic'] as const){
    const {model}=await configured(protocol,protocol==='anthropic'?'anthropic-system':'openai-legacy',protocol==='anthropic'?'5m':undefined);
    let body:Record<string,unknown>={};globalThis.fetch=async(_url,init)=>{body=JSON.parse(String(init?.body));return success(protocol);};
    await streamChatDetailed('oneapi',model,[{role:'system',content:'synthetic rules'},{role:'user',content:'synthetic'}],()=>undefined,undefined,tools,'synthetic-key',undefined,undefined,
      {singleProvider:true,maxAttempts:1,localeEnhancement:{profile:'off',autoByProvider:true,stacks:[],glossaryOverrides:{}}});
    const wire=body.tools as Array<Record<string,unknown>>;assert.equal(wire.length,2);
    const actual=measureContextUsage([],tools,{providerId:'oneapi',model,protocol});
    assert.equal(actual.nativeTools?.bytes,new TextEncoder().encode(JSON.stringify(wire)).byteLength);
    if(protocol==='openai'){assert.ok(wire[0].function);assert.equal(wire[0].name,undefined);}
    else if(protocol==='responses'){assert.equal(wire[0].name,'mcp_fixture');assert.ok(wire[0].parameters);assert.equal(wire[0].function,undefined);}
    else {assert.equal(wire[0].name,'mcp_fixture');assert.ok(wire[0].input_schema);assert.equal(wire[0].parameters,undefined);}
  }
});

test('默认请求基线与真实出站实验可比较；费用退化只暂停附加参数，无额外请求且保留账本',async()=>{
  const {captureCacheGuardBaseline}=await import('../api/cachePolicyGuard');
  const {recordUsage,readUsageLedger}=await import('../api/usageLedger');
  const {recentRequestAuditView}=await import('../api/recentRequestAudits');
  const {parseCachePolicyCircuit,pausedCachePolicyCircuit,cachePolicyCircuitId}=await import('../api/cachePolicyCircuit');
  const {flushPersistentKv}=await import('../api/persistentKv');
  const {model,policy}=await configured();
  const session='guard-runtime-'+model,bodies:Record<string,unknown>[]=[],events:RequestObservation[]=[];
  let cached=70;
  globalThis.fetch=async(_url,init)=>{bodies.push(JSON.parse(String(init?.body)));return success('responses',cached);};
  config.saveProviderOverride('oneapi',{modelCapabilities:{[model]:{cachePolicy:{...policy,enabled:false}}}});
  for(let index=0;index<8;index++){
    const observed:RequestObservation[]=[];await call(model,observed,1,'baseline-'+index,false,session);
    events.push(...observed);recordUsage(observed[0],'chat',session,prices);
  }
  let ledger=readUsageLedger();
  const baseline=captureCacheGuardBaseline(recentRequestAuditView(ledger.requestAuditHistory,ledger.budgetReceipts).receipts,{providerId:'oneapi',model});
  assert.ok(baseline);assert.equal(baseline.samples,8);
  config.saveProviderOverride('oneapi',{modelCapabilities:{[model]:{cachePolicy:{...policy,guardBaseline:baseline}}}});
  cached=0;
  for(let index=0;index<8;index++){
    const observed:RequestObservation[]=[];await call(model,observed,1,'experiment-'+index,false,session);
    assert.equal(observed[0].audit?.cachePolicy?.state,'applied');
    assert.deepEqual(observed[0].audit?.cachePolicy?.guardScope,events[0].audit?.cachePolicy?.guardScope);
    events.push(...observed);recordUsage(observed[0],'chat',session,prices);
  }
  ledger=readUsageLedger();const originalEntries=JSON.stringify(ledger.entries);
  const result=await call(model,[],1,'next normal question',false,session);
  assert.equal(result.text,'OK');assert.equal(bodies.length,17);
  assert.ok(bodies[8].prompt_cache_key);assert.equal(bodies[16].prompt_cache_key,undefined);
  assert.equal(result.audit?.cachePolicy?.reason,'guard-cost');assert.equal(result.audit?.cachePolicy?.circuitStatus,'stored');
  assert.equal(JSON.stringify(readUsageLedger().entries),originalEntries);
  await flushPersistentKv([CACHE_POLICY_CIRCUIT_KEY]);
  assert.ok(pausedCachePolicyCircuit(parseCachePolicyCircuit(disk.get(CACHE_POLICY_CIRCUIT_KEY)!),cachePolicyCircuitId(policy)!));
  const restarted=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',`
    import fs from 'node:fs';const input=JSON.parse(fs.readFileSync(0,'utf8'));
    globalThis.localStorage={getItem:key=>key===input.key?input.state:null};
    const {readCachePolicyCircuit}=await import('./src/api/cachePolicyCircuit.ts');
    process.stdout.write(await readCachePolicyCircuit(input.policy));
  `],{input:JSON.stringify({policy,key:CACHE_POLICY_CIRCUIT_KEY,state:disk.get(CACHE_POLICY_CIRCUIT_KEY)}),encoding:'utf8',timeout:10000});
  assert.equal(restarted.status,0,restarted.stderr);assert.equal(restarted.stdout,'open');
  assert.equal(result.audit?.performance?.inputTokens,100);assert.equal(result.audit?.performance?.outputTokens,7);
  assert.ok(result.audit?.performance?.firstOutputMs!==undefined);
  const after=await call(model,[],1,'after restart state check',false,session);
  assert.equal(after.audit?.cachePolicy?.reason,'circuit-open');assert.equal(bodies[17].prompt_cache_key,undefined);
});
