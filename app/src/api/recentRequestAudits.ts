import {parseBudgetReceipts,type UsageBudgetReceipt} from './usageBudgetReceipt';

export const MAX_RECENT_AUDITS=512;
export const MAX_RECENT_AUDIT_BYTES=1024*1024;
export interface RecentRequestAudits {revision:1;omitted:number;receipts:UsageBudgetReceipt[]}
export type RecentAuditState={state:'available';value:RecentRequestAudits}|{state:'invalid'};
const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).byteLength;
const count=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>=0;

/** 辅助审计损坏不得清空财务账本；调用方保留原值并明确展示不可用。 */
export function readRecentRequestAudits(raw:unknown):RecentAuditState {
  if(raw===undefined)return {state:'available',value:{revision:1,omitted:0,receipts:[]}};
  try{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return {state:'invalid'};
    const value=raw as RecentRequestAudits;
    if(value.revision!==1||!count(value.omitted)||!Array.isArray(value.receipts)||value.receipts.length>MAX_RECENT_AUDITS||bytes(raw)>MAX_RECENT_AUDIT_BYTES)return {state:'invalid'};
    const receipts=parseBudgetReceipts(value.receipts)!;
    if(receipts.some(row=>!row.audit))return {state:'invalid'};
    return {state:'available',value:{revision:1,omitted:value.omitted,receipts}};
  }catch{return {state:'invalid'};}
}

/** 独立有界的观测窗口，不新增、删除或释放任何财务去重回执。 */
export function appendRecentRequestAudit(raw:unknown,receipt:UsageBudgetReceipt|undefined,maximumBytes=MAX_RECENT_AUDIT_BYTES):unknown {
  if(!Number.isFinite(maximumBytes)||maximumBytes<128)return raw;
  const capacity=Math.min(MAX_RECENT_AUDIT_BYTES,Math.floor(maximumBytes));
  const parsed=readRecentRequestAudits(raw);if(parsed.state==='invalid')return raw;
  const previous=parsed.value;
  if(!receipt&&raw===undefined)return raw;
  let checked:UsageBudgetReceipt|undefined;
  if(receipt){try{checked=parseBudgetReceipts([receipt])![0];if(!checked.audit)return raw;}catch{return raw;}}
  if(checked&&previous.receipts.some(row=>row.requestId===checked.requestId))return raw;
  const receipts=[...previous.receipts,...(checked?[checked]:[])];let omitted=previous.omitted;
  const sizes=receipts.map(bytes);let size=sizes.reduce((sum,n)=>sum+n+1,128),start=0;
  while(receipts.length-start>MAX_RECENT_AUDITS||size>capacity){size-=sizes[start]+1;start++;omitted++;}
  if(!count(omitted))return raw;
  return {revision:1,omitted,receipts:receipts.slice(start)} satisfies RecentRequestAudits;
}

/** 新窗口优先，旧预算审计补齐；同一请求只展示一次，金额仍以财务回执为准。 */
export function recentRequestAuditView(raw:unknown,budget:readonly UsageBudgetReceipt[]=[]):{
  receipts:UsageBudgetReceipt[];unavailable:boolean;omitted:number;
} {
  const parsed=readRecentRequestAudits(raw),financial=new Map(budget.map(row=>[row.requestId,row]));
  const recent=parsed.state==='available'?parsed.value.receipts.toReversed():[];
  const seen=new Set<string>(),receipts:UsageBudgetReceipt[]=[];
  for(const row of [...recent,...budget.toReversed()]){
    if(!row.audit||seen.has(row.requestId))continue;
    seen.add(row.requestId);const original=financial.get(row.requestId);
    receipts.push(original?{...row,cost:original.cost,uncertaintyUnits:original.uncertaintyUnits}:row);
    if(receipts.length===MAX_RECENT_AUDITS)break;
  }
  return {receipts,unavailable:parsed.state==='invalid',omitted:parsed.state==='available'?parsed.value.omitted:0};
}
