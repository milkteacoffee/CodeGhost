import type {CacheTaskTracker} from './cacheTaskQualityStore';
import type {CachePolicyAudit} from './modelCachePolicy';
import {verificationDigest} from './verificationIdentity';

const MAX_CACHE_TASK_REQUEST_CHARACTERS=2*1024*1024;
const OVERSIZE_CACHE_TASK_INPUT='unavailable-oversize-input';

function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)]));
  return value;
}
/** 取最终参数投影前的首请求身份，只保留摘要，不读取或改动费用事实。 */
export async function applyCacheTaskGuard(input:{tracker?:CacheTaskTracker;request:Record<string,unknown>;pricing:unknown;
  result:{request:Record<string,unknown>;audit:CachePolicyAudit}}) {
  const {tracker,result}=input,scope=result.audit.guardScope;
  if(!tracker||!scope)return result;
  const raw=JSON.stringify(input.request),oversize=typeof raw!=='string'||raw.length>MAX_CACHE_TASK_REQUEST_CHARACTERS;
  const excluded=oversize||input.request.cachedContent!==undefined;
  const decision=await tracker.prepare({...scope,pricingDigest:verificationDigest(JSON.stringify(canonical(input.pricing))),
    inputDigest:verificationDigest(oversize?OVERSIZE_CACHE_TASK_INPUT:raw),applied:result.audit.state==='applied',cycleId:result.audit.cycleId,
    ...(excluded?{excluded:true}:{})});
  if(result.audit.state==='applied'&&['task-validation','task-evidence','task-state-unavailable'].includes(decision))
    return {request:input.request,audit:{...result.audit,state:'not-applied' as const,reason:'guard-'+decision,parameters:undefined}};
  return result;
}
