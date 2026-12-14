import type {VerificationRecord} from '../data/types';
import {restoreWorkspaceCodeVersion,verificationVersionStatus,type WorkspaceCodeVersion} from './workspaceVersion';
import {verificationDigest,verificationIdentity} from './verificationIdentity';
import { trustedPlatformSnapshot } from './projectFactChecks';

const HASH=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const CACHE_TASK_QUALITY_KEY='codeghost.cache-task-quality.v1';
export const CACHE_TASK_CAPACITY=256,CACHE_TASK_LIFETIME=7*86400000;
export type CacheTaskOutcome='pending'|'passed'|'failed'|'unverified'|'cancelled';
export interface CacheTaskRoute {routeDigest:string;recipeDigest:string;pricingDigest:string;inputDigest:string;cycleId?:string;applied:boolean;excluded?:boolean}
export interface CacheTaskReceipt {id:string;startedAt:number;endedAt?:number;initialDigest:string;route?:CacheTaskRoute;
  mixed:boolean;requests:number;outcome:CacheTaskOutcome;contractDigest?:string}
export interface CacheTaskState {revision:1;receipts:CacheTaskReceipt[];omitted?:number}
const integer=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>=0;
const hash=(n:unknown):n is string=>typeof n==='string'&&HASH.test(n);

/** 只记录本机不可逆身份与计数；损坏、重复或超容量记录拒绝，不能按空历史准入。 */
export function restoreCacheTaskState(raw:string|null):CacheTaskState {
  if(raw===null)return {revision:1,receipts:[]};
  if(raw.length>262144)throw new Error('CACHE_TASK_QUALITY_INVALID');
  const value=JSON.parse(raw) as CacheTaskState,seen=new Set<string>();
  if(value?.revision!==1||!Array.isArray(value.receipts)||value.receipts.length>CACHE_TASK_CAPACITY
    ||value.omitted!==undefined&&!integer(value.omitted))throw new Error('CACHE_TASK_QUALITY_INVALID');
  const receipts=value.receipts.map(row=>{
    if(!row||typeof row.id!=='string'||!UUID.test(row.id)||seen.has(row.id)||!hash(row.initialDigest)||!integer(row.startedAt)
      ||row.endedAt!==undefined&&(!integer(row.endedAt)||row.endedAt<row.startedAt)||typeof row.mixed!=='boolean'
      ||!integer(row.requests)||row.requests>1024||!['pending','passed','failed','unverified','cancelled'].includes(row.outcome)
      ||row.outcome==='pending'&&row.endedAt!==undefined||row.outcome!=='pending'&&row.endedAt===undefined
      ||row.contractDigest!==undefined&&!hash(row.contractDigest)||['passed','failed'].includes(row.outcome)&&!row.contractDigest)
      throw new Error('CACHE_TASK_QUALITY_INVALID');
    let route:CacheTaskRoute|undefined;
    if(row.route){
      const r=row.route;
      if(![r.routeDigest,r.recipeDigest,r.pricingDigest,r.inputDigest].every(hash)||typeof r.applied!=='boolean'
        ||r.excluded!==undefined&&typeof r.excluded!=='boolean'
        ||r.cycleId!==undefined&&(typeof r.cycleId!=='string'||!UUID.test(r.cycleId))||r.applied&&!r.cycleId)throw new Error('CACHE_TASK_QUALITY_INVALID');
      route={routeDigest:r.routeDigest,recipeDigest:r.recipeDigest,pricingDigest:r.pricingDigest,inputDigest:r.inputDigest,
        applied:r.applied,...(r.cycleId?{cycleId:r.cycleId}:{}),...(r.excluded===true?{excluded:true}:{})};
    }
    seen.add(row.id);
    return {id:row.id,startedAt:row.startedAt,initialDigest:row.initialDigest,mixed:row.mixed,requests:row.requests,outcome:row.outcome,
      ...(route?{route}:{}),...(row.endedAt!==undefined?{endedAt:row.endedAt}:{}),...(row.contractDigest?{contractDigest:row.contractDigest}:{})};
  });
  return {revision:1,receipts,...(value.omitted!==undefined?{omitted:value.omitted}:{})};
}
export function cacheTaskInitialDigest(workspace:string,version:WorkspaceCodeVersion|undefined):string|undefined {
  const v=restoreWorkspaceCodeVersion(version);if(!workspace.trim()||!v?.runtimeId||!v.environmentFingerprint)return;
  return verificationDigest(JSON.stringify([workspace.replaceAll('\\','/').replace(/\/+$/,''),v.fingerprint,v.environmentFingerprint,v.runtimeId]));
}
/** 平台发现合同、当前代码及真实退出码缺一时保持未验证；不读取模型结论。 */
export function cacheTaskVerification(record:VerificationRecord|undefined,current:WorkspaceCodeVersion|undefined,workspace:string):{
  outcome:'passed'|'failed'|'unverified';contractDigest?:string
} {
  if(!current?.runtimeId||!current.environmentFingerprint||!record?.platformChecks||!record.writeGateRequired||record.evidenceScope?.basis!=='platform-discovery'
    ||verificationVersionStatus(record.codeVersion,current)!=='valid'||!record.checks?.length)return {outcome:'unverified'};
  const checks=record.checks;
  if(checks.some(c=>!c.cmd||!Array.isArray(c.args)||verificationVersionStatus(c.codeVersion,current)!=='valid'))return {outcome:'unverified'};
  const identities=checks.map(c=>verificationIdentity(c.cmd!,c.args!,c.cwd,workspace)).sort();
  const contractDigest=verificationDigest(JSON.stringify(identities));
  if(record.status==='passed'&&trustedPlatformSnapshot(record,workspace,current))return {outcome:'passed',contractDigest};
  if(record.status==='failed'&&checks.some(c=>c.status==='failed'&&Number.isInteger(c.exitCode)&&c.exitCode!==0))return {outcome:'failed',contractDigest};
  return {outcome:'unverified'};
}
const sameRoute=(a:CacheTaskRoute,b:CacheTaskRoute)=>a.routeDigest===b.routeDigest&&a.recipeDigest===b.recipeDigest&&a.pricingDigest===b.pricingDigest;
/** 只淘汰过期已结束观察；未结束记录保留，满容量时由调用方暂停附加缓存控制。 */
export function appendCacheTask(state:CacheTaskState,row:CacheTaskReceipt,now=Date.now()):CacheTaskState {
  if(!integer(now))throw new Error('CACHE_TASK_QUALITY_CLOCK');
  const checked=restoreCacheTaskState(JSON.stringify({revision:1,receipts:[row]})).receipts[0];
  const receipts=state.receipts.filter(r=>r.outcome==='pending'||now<(r.endedAt??r.startedAt)||now-(r.endedAt??r.startedAt)<=CACHE_TASK_LIFETIME).map(r=>structuredClone(r));
  if(receipts.some(r=>r.id===row.id))throw new Error('CACHE_TASK_QUALITY_DUPLICATE');
  if(receipts.length>=CACHE_TASK_CAPACITY)throw new Error('CACHE_TASK_QUALITY_FULL');
  const omitted=(state.omitted??0)+state.receipts.length-receipts.length;
  if(!integer(omitted))throw new Error('CACHE_TASK_QUALITY_INVALID');
  return {revision:1,receipts:[...receipts,checked],omitted};
}
export function observeCacheTaskRequest(row:CacheTaskReceipt,route:CacheTaskRoute):CacheTaskReceipt {
  if(row.outcome!=='pending')throw new Error('CACHE_TASK_QUALITY_CLOSED');
  if(row.requests>=1024)return {...row,mixed:true};
  return {...row,requests:row.requests+1,route:row.route??structuredClone(route),
    mixed:row.mixed||route.excluded===true||!!row.route&&(!sameRoute(row.route,route)||row.route.applied!==route.applied||row.route.cycleId!==route.cycleId)};
}
export type CacheTaskGuardDecision='collecting'|'unchanged'|'task-validation'|'task-evidence';
/** 完全相同首请求、初始项目、费率和验证合同才可比较；保守停用不声称因果。 */
export function evaluateCacheTaskGuard(state:CacheTaskState,current:CacheTaskReceipt,now=Date.now()):CacheTaskGuardDecision {
  const route=current.route;if(!route?.applied||route.excluded===true||current.mixed||!integer(now)||now<current.startedAt)return 'collecting';
  const candidates=state.receipts.filter(row=>row.id!==current.id&&!row.mixed&&row.route&&row.route.excluded!==true&&sameRoute(row.route,route)
    &&row.route.inputDigest===route.inputDigest&&row.initialDigest===current.initialDigest&&row.startedAt<=now
    &&now-row.startedAt<=CACHE_TASK_LIFETIME&&row.outcome!=='cancelled');
  const experiments=candidates.filter(row=>row.route!.applied&&row.route!.cycleId===route.cycleId);
  const first=Math.min(current.startedAt,...experiments.map(row=>row.startedAt));
  const defaults=candidates.filter(row=>!row.route!.applied&&row.startedAt<first&&row.outcome!=='pending');
  const contract=experiments.findLast(row=>row.contractDigest)?.contractDigest;
  if(!contract)return 'collecting';
  const comparable=(rows:CacheTaskReceipt[])=>rows.filter(row=>!row.contractDigest||row.contractDigest===contract).sort((a,b)=>b.startedAt-a.startedAt).slice(0,64);
  const baseline=comparable(defaults),observed=comparable(experiments).filter(row=>row.outcome!=='pending'||now-row.startedAt>600000);
  if(baseline.length<8||observed.length<8)return 'collecting';
  const summary=(rows:CacheTaskReceipt[])=>{
    const known=rows.filter(row=>row.outcome==='passed'||row.outcome==='failed');
    return {coverage:known.length/rows.length,failed:known.length?known.filter(row=>row.outcome==='failed').length/known.length:undefined};
  };
  const a=summary(baseline),b=summary(observed);
  if(b.coverage<a.coverage-0.2)return 'task-evidence';
  if(a.failed!==undefined&&b.failed!==undefined&&b.failed>a.failed+0.2)return 'task-validation';
  return 'unchanged';
}
