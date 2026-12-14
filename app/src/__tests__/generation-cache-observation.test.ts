import assert from 'node:assert/strict';
import {test} from 'node:test';
import {captureGenerationUsage,observeGenerationUsage} from '../api/generation/usageCapture';
import {restoreCacheObservation,summarizeCacheSamples} from '../api/cacheTelemetry';
import {accountGenerationLedger} from '../api/generation/usageAccounting';
import {readUsageLedger} from '../api/usageLedger';
import {recentRequestAuditView} from '../api/recentRequestAudits';
import {installPersistentKvFixture} from './persistent-kv-fixture';

const memory=new Map<string,string>();
Object.assign(globalThis,{localStorage:{getItem:(key:string)=>memory.get(key)??null,setItem:(key:string,value:string)=>memory.set(key,value),removeItem:(key:string)=>memory.delete(key)},
  window:{__CODEGHOST_TEST__:true,__TAURI_INTERNALS__:{invoke:async()=>null}}});
installPersistentKvFixture();

test('Gemini原生usageMetadata读取量独立保存，累计回执覆盖不重复相加',()=>{
  const signal=new AbortController().signal,read=captureGenerationUsage(signal);
  const payload={usageMetadata:{promptTokenCount:1000,candidatesTokenCount:50,cachedContentTokenCount:800}};
  observeGenerationUsage(signal,payload);observeGenerationUsage(signal,payload);
  assert.equal(read()?.inputTokens,1000);assert.equal(read()?.cacheReadTokens,800);
  const cache=read.cache()!;assert.equal(cache.protocol,'gemini');assert.equal(cache.readTokens,800);
  assert.deepEqual(restoreCacheObservation(JSON.parse(JSON.stringify(cache))),cache);
  assert.equal(summarizeCacheSamples([{requestId:'one',cache}]).rate,0.8);
});

test('原生缺失、实际零、非法和超总输入计数分开，不猜缓存写入量',()=>{
  for(const [cached,expected] of [[undefined,'not-reported'],[0,'reported'],[-1,'invalid'],[1001,'invalid']] as const){
    const signal=new AbortController().signal,read=captureGenerationUsage(signal);
    observeGenerationUsage(signal,{usageMetadata:{promptTokenCount:1000,candidatesTokenCount:50,cachedContentTokenCount:cached}});
    assert.equal(read.cache()?.cacheTelemetry,expected);assert.equal(read.cache()?.writes,undefined);
    assert.equal(summarizeCacheSamples([{requestId:'one',cache:read.cache()}]).rate,cached===0?0:undefined);
  }
});

test('OpenAI生成原始协议保持，失败与取消后的已收到缓存事实可持久对账',()=>{
  for(const outcome of ['failure','cancelled'] as const){
    const controller=new AbortController(),read=captureGenerationUsage(controller.signal);
    observeGenerationUsage(controller.signal,{usage:{input_tokens:100,output_tokens:20,input_tokens_details:{cached_tokens:30}}});
    controller.abort();
    accountGenerationLedger({providerId:'synthetic-generation',model:'synthetic-'+outcome,outcome,sessionId:'fixture-cache-session',usage:read(),cache:read.cache()});
    const ledger=readUsageLedger(),receipt=recentRequestAuditView(ledger.requestAuditHistory,ledger.budgetReceipts).receipts
      .find(row=>row.audit?.model==='synthetic-'+outcome)!;
    assert.ok(receipt);assert.equal(receipt.audit?.outcome,outcome);assert.equal(receipt.audit?.cache?.readTokens,30);
    assert.equal(receipt.audit?.cache?.protocol,'responses');assert.ok(receipt.uncertaintyUnits>0);
  }
});

test('不同生成项不复用前项观察，无用量的二进制产物保持未知',()=>{
  const first=new AbortController().signal,second=new AbortController().signal;
  const readFirst=captureGenerationUsage(first),readSecond=captureGenerationUsage(second);
  observeGenerationUsage(first,{usageMetadata:{promptTokenCount:100,candidatesTokenCount:10,cachedContentTokenCount:50}});
  observeGenerationUsage(second,{output:{url:'https://synthetic.example/output.png'}});
  assert.equal(readFirst.cache()?.readTokens,50);assert.equal(readSecond.cache(),undefined);assert.equal(readSecond(),undefined);
});
