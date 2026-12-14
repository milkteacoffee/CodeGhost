import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {appendCacheTask,restoreCacheTaskState,observeCacheTaskRequest,evaluateCacheTaskGuard,cacheTaskVerification,cacheTaskInitialDigest,
  type CacheTaskReceipt,type CacheTaskState} from '../api/cacheTaskQuality';
import {createCacheTaskQualityStore} from '../api/cacheTaskQualityStore';
import type {WorkspaceCodeVersion} from '../api/workspaceVersion';
import type {VerificationRecord} from '../data/types';
const now=Date.now(),hash='a'.repeat(64),cycle=crypto.randomUUID();
const route={routeDigest:hash,recipeDigest:'b'.repeat(64),pricingDigest:'c'.repeat(64),inputDigest:'d'.repeat(64),applied:true,cycleId:cycle};
const version:WorkspaceCodeVersion={fingerprint:hash,files:1,scope:'non-ignored-workspace',capturedAt:now,runtimeId:'e'.repeat(64),environmentFingerprint:'1'.repeat(64),mutationRevision:'2'.repeat(64)};
const receipt=(applied=true,index=0):CacheTaskReceipt=>({id:crypto.randomUUID(),startedAt:now-(applied?10000:20000)-index,endedAt:now-1000,initialDigest:hash,
  route:{...route,applied,...(!applied?{cycleId:undefined}:{})},mixed:false,requests:1,outcome:'passed',contractDigest:'f'.repeat(64)});
const state=():CacheTaskState=>({revision:1,receipts:[...Array.from({length:8},(_,i)=>receipt(false,i)),...Array.from({length:8},(_,i)=>receipt(true,i))]});
const current=():CacheTaskReceipt=>({...receipt(),startedAt:now,endedAt:undefined,outcome:'pending'});
test('同初始项目／首请求／合同的8对8任务比较，退出失败与验证缺口分别停用',()=>{
  assert.equal(evaluateCacheTaskGuard(state(),current(),now),'unchanged');
  const failed=state();failed.receipts.filter(r=>r.route!.applied).slice(0,2).forEach(r=>{r.outcome='failed';});
  assert.equal(evaluateCacheTaskGuard(failed,current(),now),'task-validation');
  const unknown=state();unknown.receipts.filter(r=>r.route!.applied).slice(0,2).forEach(r=>{r.outcome='unverified';delete r.contractDigest;});
  assert.equal(evaluateCacheTaskGuard(unknown,current(),now),'task-evidence');
});
test('不同代码、实际首请求、费率、模型、模板、合同或配置周期不能借用质量样本',()=>{
  for(const mutate of [(r:CacheTaskReceipt)=>{r.initialDigest='0'.repeat(64);},(r:CacheTaskReceipt)=>{r.route!.inputDigest='0'.repeat(64);},
    (r:CacheTaskReceipt)=>{r.route!.pricingDigest='0'.repeat(64);},(r:CacheTaskReceipt)=>{r.route!.routeDigest='0'.repeat(64);},
    (r:CacheTaskReceipt)=>{r.route!.recipeDigest='0'.repeat(64);},(r:CacheTaskReceipt)=>{r.contractDigest='0'.repeat(64);},
    (r:CacheTaskReceipt)=>{r.route!.cycleId=crypto.randomUUID();}]){
    const s=state();s.receipts.filter(r=>r.route!.applied).forEach(r=>{mutate(r);r.outcome='failed';});
    assert.equal(evaluateCacheTaskGuard(s,current(),now),'collecting');
  }
});
test('取消和混合路由不冒充失败，崩溃在途经过10分钟只记缺证不造退出码',()=>{
  for(const patch of [{outcome:'cancelled' as const},{mixed:true}]){const s=state();s.receipts.filter(r=>r.route!.applied).forEach(r=>Object.assign(r,patch));
    assert.equal(evaluateCacheTaskGuard(s,current(),now),'collecting');}
  const s=state();s.receipts.filter(r=>r.route!.applied).slice(0,2).forEach(r=>{r.outcome='pending';delete r.endedAt;});
  assert.equal(evaluateCacheTaskGuard(s,current(),now),'collecting');
  assert.equal(evaluateCacheTaskGuard(s,current(),now+600001),'task-evidence');
  const a=observeCacheTaskRequest(current(),route),b=observeCacheTaskRequest(a,{...route,routeDigest:'0'.repeat(64)});
  assert.equal(a.mixed,false);assert.equal(b.mixed,true);
  const excluded=observeCacheTaskRequest({...current(),route:undefined},{...route,excluded:true});
  assert.equal(excluded.mixed,true);assert.equal(evaluateCacheTaskGuard(s,excluded,now+600001),'collecting');
  const restored=restoreCacheTaskState(JSON.stringify({revision:1,receipts:[excluded]})).receipts[0];
  assert.equal(restored.route?.excluded,true);assert.equal(restored.mixed,true);
  assert.equal(evaluateCacheTaskGuard(s,restored,now+600001),'collecting');
  assert.throws(()=>restoreCacheTaskState(JSON.stringify({revision:1,receipts:[{...excluded,route:{...excluded.route,excluded:'yes'}}]})));
});
test('平台发现、当前版本和零退出码共同证明通过；模型文字或旧验证不能自证',()=>{
  const check={cmd:'node',args:['test.mjs'],cwd:'D:/fixture',status:'passed' as const,exitCode:0,codeVersion:version,
    evidenceScope:{runId:'fixture',paths:['a.ts'],basis:'platform-discovery' as const,recordedAt:new Date(now).toISOString()}};
  const record:VerificationRecord={...check,checks:[check],platformChecks:true,writeGateRequired:true};
  for (const checks of [[check,check],[{...check,testFailureCount:1}],[{...check,evidenceScope:undefined}]]) {
    assert.equal(cacheTaskVerification({...record,checks},version,'D:/fixture').outcome,'unverified');
  }
  assert.equal(cacheTaskVerification(record,version,'D:/fixture').outcome,'passed');
  for(const patch of [{platformChecks:false},{writeGateRequired:false},{exitCode:1},{codeVersion:{...version,fingerprint:'0'.repeat(64)}}])
    assert.equal(cacheTaskVerification({...record,...patch},version,'D:/fixture').outcome,'unverified');
  assert.equal(cacheTaskVerification({...record,status:'failed',checks:[{...check,status:'failed',exitCode:1}]},version,'D:/fixture').outcome,'failed');
  assert.equal(cacheTaskVerification({...record,checks:[{...check,exitCode:undefined}]},version,'D:/fixture').outcome,'unverified');
  assert.notEqual(cacheTaskInitialDigest('D:/a',version),cacheTaskInitialDigest('D:/b',version));
  assert.equal(cacheTaskInitialDigest('D:/a',{...version,runtimeId:undefined}),undefined);
  assert.equal(cacheTaskInitialDigest('D:/a',{...version,environmentFingerprint:undefined}),undefined);
  assert.equal(cacheTaskVerification(record,{...version,environmentFingerprint:undefined},'D:/fixture').outcome,'unverified');
});
test('状态白名单和容量不覆盖在途，跨实例读取原记录，不落盘命令／路径／输出',async()=>{
  let raw:string|null=null,warnings=0;const deps={read:async()=>raw,write:async(before:string|null,next:string)=>{if(raw!==before)return false;raw=next;return true;},now:()=>now,warn:()=>{warnings++;}};
  const first=await createCacheTaskQualityStore(deps).start('D:/private-project',version);assert(first);await first.prepare(route);
  const disk=restoreCacheTaskState(raw);assert.equal(disk.receipts[0].outcome,'pending');
  await first.finish(undefined,version);assert.equal(restoreCacheTaskState(raw).receipts[0].outcome,'unverified');
  assert(!raw!.includes('private-project'));assert(!raw!.includes('test.mjs'));assert.equal(warnings,0);
  assert.throws(()=>appendCacheTask({revision:1,receipts:Array.from({length:256},()=>current())},current(),now),/FULL/);
  for(const value of ['broken',JSON.stringify({...disk,receipts:[disk.receipts[0],disk.receipts[0]]})])assert.throws(()=>restoreCacheTaskState(value));
  raw='broken';assert.equal(await createCacheTaskQualityStore(deps).start('D:/private-project',version),undefined);assert.equal(raw,'broken');assert.equal(warnings,1);
  let recoveryRaw:string|null=null,failWrites=false;
  const recoveryStore=createCacheTaskQualityStore({read:async()=>recoveryRaw,write:async(before,next)=>{
    if(failWrites||recoveryRaw!==before)return false;recoveryRaw=next;return true;
  },now:()=>now,warn:()=>{warnings++;}});
  const unavailable=await recoveryStore.start('D:/private-project',version);assert(unavailable);
  failWrites=true;assert.equal(await unavailable.prepare(route),'task-state-unavailable');failWrites=false;
  await unavailable.finish(undefined,version);
  const unavailableRow=restoreCacheTaskState(recoveryRaw).receipts[0];
  assert.equal(unavailableRow.mixed,true);assert.equal(unavailableRow.outcome,'unverified');
});
test('跨进程恢复只消费序列化事实，坏状态保留；已过期观察计数明确',()=>{
  const s=state();s.receipts.filter(r=>r.route!.applied).slice(0,2).forEach(r=>{r.outcome='failed';});
  const result=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',
    "import fs from 'node:fs';const x=JSON.parse(fs.readFileSync(0,'utf8'));const m=await import('./src/api/cacheTaskQuality.ts');process.stdout.write(m.evaluateCacheTaskGuard(m.restoreCacheTaskState(x.state),x.current,x.now));"],
    {input:JSON.stringify({state:JSON.stringify(s),current:current(),now}),encoding:'utf8',timeout:10000});
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'task-validation');
  const old=receipt(false);old.startedAt=now-9*86400000;old.endedAt=now-8*86400000;
  const next=appendCacheTask({revision:1,receipts:[old],omitted:2},current(),now);assert.equal(next.omitted,3);assert.equal(next.receipts.length,1);
});
