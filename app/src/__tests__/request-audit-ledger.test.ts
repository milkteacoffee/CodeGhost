import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appendUsage,parseUsageLedger,recordUsage,readUsageLedger} from '../api/usageLedger';
import {recentRequestAuditView} from '../api/recentRequestAudits';
import {flushPersistentKv} from '../api/persistentKv';
import {createPersistentKvFixture} from './persistent-kv-fixture';
import type {RequestObservation} from '../api/requestObservation';
const now=Date.parse('2026-12-11T12:00:00Z'),prices={inputPerMillion:2,outputPerMillion:6,currency:'CNY' as const};
function event(id:string):RequestObservation{return {providerId:'fixture',model:'synthetic-model',probe:false,outcome:'success',durationMs:1,
  usage:{inputTokens:100,outputTokens:7},audit:{selectedProviderId:'fixture',selectedModel:'synthetic-model',providerId:'fixture',model:'synthetic-model',
    outcome:'success',routeReason:'selected',retryAttempt:0,attemptId:id}};}
test('非预约的生产观察持久保存，财务桶与旧算法一致且不创建预算回执',()=>{
  const input=event('synthetic-unreserved'),actual=appendUsage(parseUsageLedger(null),input,'chat','synthetic-session',prices,now);
  const baseline=appendUsage(parseUsageLedger(null),{...input,audit:undefined},'chat','synthetic-session',prices,now);
  assert.deepEqual(actual.entries,baseline.entries);assert.equal(actual.budgetReceipts,undefined);
  const restored=parseUsageLedger(JSON.stringify(actual)),view=recentRequestAuditView(restored.requestAuditHistory);
  assert.equal(view.receipts.length,1);assert.equal(view.receipts[0].audit?.attemptId,'synthetic-unreserved');
  assert.equal(view.receipts[0].audit?.pricing?.currency,'CNY');assert.equal(view.receipts[0].cost,actual.entries[0].cost);
});
test('有限额回执仍用原财务ID去重，新观察窗口不增加请求数或扣费',()=>{
  const input={...event('synthetic-attempt'),requestId:'synthetic-budget',requestDay:'2026-12-11'};
  const first=appendUsage(parseUsageLedger(null),input,'chat',undefined,prices,now);
  assert.equal(appendUsage(first,input,'chat',undefined,prices,now),first);
  assert.equal(first.entries[0].requests,1);assert.equal(first.budgetReceipts?.length,1);
  assert.equal(recentRequestAuditView(first.requestAuditHistory,first.budgetReceipts).receipts.length,1);
});
test('辅助审计损坏保留原值，核心费用和已有预算回执继续记账',()=>{
  const broken={revision:9,receipts:['synthetic preserved']},base={...parseUsageLedger(null),requestAuditHistory:broken};
  const actual=appendUsage(parseUsageLedger(JSON.stringify(base)),event('next'),'chat',undefined,prices,now);
  assert.deepEqual(actual.requestAuditHistory,broken);assert.equal(actual.entries[0].requests,1);assert.ok(actual.entries[0].cost>0);
  assert.equal(recentRequestAuditView(actual.requestAuditHistory).unavailable,true);
});
test('失败费用未知独立保留，观测记录不把缺失用量核销为零',()=>{
  const input={...event('synthetic-failed'),outcome:'failure' as const,usage:undefined};
  const ledger=appendUsage(parseUsageLedger(null),input,'chat',undefined,prices,now);
  const row=recentRequestAuditView(ledger.requestAuditHistory).receipts[0];
  assert.equal(ledger.entries[0].failures,1);assert.equal(ledger.entries[0].unpricedRequests,1);assert.ok(row.uncertaintyUnits>0);
});
test('原子落盘前冻结审计对象，调用方后续修改不污染原记录',async()=>{
  const disk=new Map<string,string>(),legacy=new Map<string,string>();
  Object.assign(globalThis,{localStorage:{getItem:(key:string)=>legacy.get(key)??null,setItem:(key:string,value:string)=>legacy.set(key,value),removeItem:(key:string)=>legacy.delete(key)},
    window:{__CODEGHOST_TEST__:true,__TAURI_INTERNALS__:{invoke:createPersistentKvFixture(async()=>null,disk)}}});
  const input=event('synthetic-immutable');recordUsage(input,'chat','synthetic-session',prices,now);input.audit!.model='mutated-later';
  await flushPersistentKv();const view=recentRequestAuditView(readUsageLedger().requestAuditHistory);
  assert.equal(view.receipts[0].audit?.model,'synthetic-model');assert.ok(disk.get('codeghost.usage-ledger.v1'));
});
test('已保存和未保存配置探活保留实际请求身份与缓存计数',async()=>{
  const {streamUnsavedConfigurationProbe,testProviderConnection}=await import('../api/chat');
  const config=await import('../api/providerConfig');
  const host=window.__TAURI_INTERNALS__!,native=host.invoke;
  host.invoke=((command:string,args?:Record<string,unknown>)=>command==='get_api_key'?Promise.resolve('synthetic-key'):native(command,args)) as typeof native;
  config.saveProviderOverride('oneapi',{enabled:true,baseUrl:'https://relay.example/v1',protocol:'openai',models:['synthetic-probe-model'],pricing:{'synthetic-probe-model':prices}});
  const previous=globalThis.fetch;
  globalThis.fetch=async()=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+'\n\ndata: '+JSON.stringify({usage:{prompt_tokens:100,completion_tokens:1,prompt_tokens_details:{cached_tokens:70}}})+'\n\ndata: [DONE]\n\n', {headers:{'content-type':'text/event-stream'}});
  try{
    await testProviderConnection('oneapi','synthetic-probe-model');
    await streamUnsavedConfigurationProbe({providerId:'oneapi',baseUrl:'https://relay.example/v1',protocol:'openai',apiKey:'synthetic-key'},'synthetic-probe-model',[{role:'user',content:'synthetic'}],[]);
    await flushPersistentKv();
    const rows=recentRequestAuditView(readUsageLedger().requestAuditHistory).receipts.filter(row=>row.audit?.purpose==='probe');
    assert.equal(rows.length,2);assert.notEqual(rows[0].requestId,rows[1].requestId);
    for(const row of rows){assert.equal(row.audit?.cache?.readTokens,70);assert.equal(row.audit?.cache?.inputTokens,100);assert.ok(row.audit?.attemptId);}
  }finally{globalThis.fetch=previous;host.invoke=native;}
});
