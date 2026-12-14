import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cachePolicyGuardScope, captureCacheGuardBaseline, evaluateCachePolicyGuard,
  restoreCacheGuardBaseline, restoreCacheRequestPerformance } from '../api/cachePolicyGuard';
import type { UsageBudgetReceipt } from '../api/usageBudgetReceipt';
import { createCacheObservationTracker } from '../api/cacheTelemetry';
import { restoreRequestAudit } from '../api/requestAudit';
import { spawnSync } from 'node:child_process';

const now = Date.now(), cycle = crypto.randomUUID();
const scope = cachePolicyGuardScope({ endpoint:'https://synthetic.example/v1/responses',protocol:'responses',providerId:'fixture',sessionId:'session-a',
  request:{model:'fixture-model',instructions:'stable rules',input:[{role:'user',content:'question'}],stream:true} })!;
function rows(state:'default'|'applied', count=8):UsageBudgetReceipt[] {
  return Array.from({length:count},(_,index)=>({requestId:state+'-'+index,day:new Date(now).toISOString().slice(0,10),cost:0.001,uncertaintyUnits:0,
    audit:{providerId:'fixture',model:'fixture-model',selectedProviderId:'fixture',selectedModel:'fixture-model',routeReason:'selected',outcome:'success',retryAttempt:0,
      pricing:{inputPerMillion:2,outputPerMillion:6,currency:'CNY'},
      cachePolicy:{revision:1,state,guardScope:scope,...(state==='applied'?{cycleId:cycle}:{})},
      performance:{startedAt:state==='default'?now-10000-index:now+index,durationMs:4000,firstOutputMs:1000,inputTokens:1024,outputTokens:128,responseQuality:'progress'},
      cache:(()=>{const tracker=createCacheObservationTracker('responses');tracker.read({input_tokens:1024,input_tokens_details:{cached_tokens:512}});return tracker.snapshot();})()}}));
}
const baseline = () => captureCacheGuardBaseline(rows('default'),{providerId:'fixture',model:'fixture-model'},now)!;

test('基线来自8条默认路径，单条重复、探活、取消与已启用实验不能补足样本',()=>{
  assert.equal(baseline().samples,8);
  for(const value of [rows('default',7),Array(8).fill(rows('default',1)[0]),rows('applied')])
    assert.equal(captureCacheGuardBaseline(value,{providerId:'fixture',model:'fixture-model'},now),undefined);
  for(const patch of [{purpose:'probe'},{outcome:'cancelled' as const}]){
    const values=rows('default');Object.assign(values[0].audit!,patch);
    assert.equal(captureCacheGuardBaseline(values,{providerId:'fixture',model:'fixture-model'},now),undefined);
  }
});

test('模板只冻结稳定前缀，用户问题和流式开关不会破坏比较身份',()=>{
  const input={endpoint:'https://synthetic.example/v1/responses',protocol:'responses',providerId:'fixture',sessionId:'session-a'};
  assert.deepEqual(scope,cachePolicyGuardScope({...input,request:{model:'fixture-model',instructions:'stable rules',input:'different question',stream:false}}));
  for(const value of [{...input,sessionId:'session-b'},{...input,endpoint:'https://other.example/v1/responses'},{...input,protocol:'openai'}])
    assert.notEqual(scope.routeDigest,cachePolicyGuardScope({...value,request:{model:'fixture-model',instructions:'stable rules'}})?.routeDigest);
  assert.notEqual(scope.recipeDigest,cachePolicyGuardScope({...input,request:{model:'fixture-model',instructions:'changed rules'}})?.recipeDigest);
  assert.equal(cachePolicyGuardScope({...input,sessionId:undefined,request:{}}),undefined);
  assert.equal(cachePolicyGuardScope({...input,request:{instructions:'x'.repeat(2*1024*1024)}}),undefined);
});

test('显式对象请求不混入服务默认或参数缓存实验的归因样本',()=>{
  const patch=(row:UsageBudgetReceipt)=>{row.audit!.explicitCache={revision:1,provider:'gemini',objectDigest:'c'.repeat(64),reservedInputTokens:2048};};
  const defaults=rows('default');defaults.forEach(patch);
  assert.equal(captureCacheGuardBaseline(defaults,{providerId:'fixture',model:'fixture-model'},now),undefined);
  const applied=rows('applied');applied.forEach(row=>{patch(row);row.cost=100;});
  assert.equal(evaluateCachePolicyGuard(baseline(),applied,cycle,now+100),'collecting');
});

test('合格实验不暂停，费用、延迟、覆盖和响应异常各自触发停用',()=>{
  assert.equal(evaluateCachePolicyGuard(baseline(),rows('applied'),cycle,now+100),'unchanged');
  for(const [change,expected] of [
    [(row:UsageBudgetReceipt)=>{row.cost=0.002;},'cost'],
    [(row:UsageBudgetReceipt)=>{row.audit!.performance!.firstOutputMs=2000;},'latency'],
    [(row:UsageBudgetReceipt)=>{row.audit!.cache=undefined;},'unknown-coverage'],
    [(row:UsageBudgetReceipt)=>{row.audit!.performance!.responseQuality='schema';},'response-quality'],
  ] as const){const values=rows('applied');values.forEach(change);assert.equal(evaluateCachePolicyGuard(baseline(),values,cycle,now+100),expected);}
});

test('费用未知和首段输出未知不按零，不把取消或重复请求当作8条',()=>{
  const values=rows('applied');
  values.forEach(row=>{row.uncertaintyUnits=1;row.cost=100;delete row.audit!.performance!.firstOutputMs;});
  assert.equal(evaluateCachePolicyGuard(baseline(),values,cycle,now+100),'unchanged');
  assert.equal(evaluateCachePolicyGuard(baseline(),Array(8).fill(values[0]),cycle,now+100),'collecting');
  values[0].audit!.outcome='cancelled';
  assert.equal(evaluateCachePolicyGuard(baseline(),values,cycle,now+100),'collecting');
});

test('端点、模板、费率、输入输出规模或配置周期不同不借用历史退化样本',()=>{
  for(const patch of [
    (row:UsageBudgetReceipt)=>{row.audit!.cachePolicy!.guardScope={...scope,routeDigest:'a'.repeat(64)};},
    (row:UsageBudgetReceipt)=>{row.audit!.cachePolicy!.guardScope={...scope,recipeDigest:'b'.repeat(64)};},
    (row:UsageBudgetReceipt)=>{row.audit!.pricing!.inputPerMillion=3;},
    (row:UsageBudgetReceipt)=>{row.audit!.performance!.inputTokens=8192;},
    (row:UsageBudgetReceipt)=>{row.audit!.performance!.outputTokens=1024;},
    (row:UsageBudgetReceipt)=>{row.audit!.cachePolicy!.cycleId=crypto.randomUUID();},
  ]){const values=rows('applied');values.forEach(row=>{patch(row);row.cost=10;});assert.equal(evaluateCachePolicyGuard(baseline(),values,cycle,now+100),'collecting');}
});

test('计价键顺序不影响比较，7天到期及倒退时钟暂停，损坏基线不凭空补造',()=>{
  const values=rows('applied');values.forEach(row=>{row.audit!.pricing={currency:'CNY',outputPerMillion:6,inputPerMillion:2};});
  assert.equal(evaluateCachePolicyGuard(baseline(),values,cycle,now+100),'unchanged');
  assert.equal(evaluateCachePolicyGuard(baseline(),[],cycle,now+7*86400000+1),'baseline-expired');
  assert.equal(evaluateCachePolicyGuard(baseline(),[],cycle,now-1),'baseline-expired');
  assert.equal(evaluateCachePolicyGuard({...baseline(),samples:7},values,cycle,now+100),'collecting');
});

test('持久化仅恢复标量白名单；不可能的时长、Token和基线计数被拒绝',()=>{
  assert.deepEqual(restoreCacheGuardBaseline({...baseline(),secret:'not persisted'}),baseline());
  const value=rows('applied')[0].audit!;
  assert.deepEqual(restoreRequestAudit(JSON.parse(JSON.stringify(value)))?.performance,value.performance);
  assert.equal(restoreCacheRequestPerformance({...value.performance,firstOutputMs:5000}),undefined);
  assert.equal(restoreCacheRequestPerformance({...value.performance,inputTokens:1.5}),undefined);
  assert.equal(restoreCacheRequestPerformance({...value.performance,startedAt:-1}),undefined);
  assert.equal(restoreCacheGuardBaseline({...baseline(),samples:65}),undefined);
  assert.equal(restoreCacheGuardBaseline({...baseline(),knownShare:1.01}),undefined);
});
test('全新进程从序列化基线与审计继续评估，不依赖内存计时或进程状态',()=>{
  const receipts=rows('applied');receipts.forEach(row=>{row.cost=0.002;});
  const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',`
    import fs from 'node:fs';
    const input=JSON.parse(fs.readFileSync(0,'utf8'));
    const {evaluateCachePolicyGuard}=await import('./src/api/cachePolicyGuard.ts');
    process.stdout.write(evaluateCachePolicyGuard(input.baseline,input.receipts,input.cycle,input.now));
  `],{input:JSON.stringify({baseline:baseline(),receipts,cycle,now:now+100}),encoding:'utf8',timeout:10000});
  assert.equal(child.status,0,child.stderr);assert.equal(child.stdout,'cost');
});
