import { verificationDigest } from './verificationIdentity';
import type { GenerationEndpoint } from './generation/types';

export type GeminiCacheEndpoint=Pick<GenerationEndpoint,'id'|'providerId'|'baseUrl'|'models'|'enabled'> & {shape:GenerationEndpoint['shape']|'gemini-text'};

export const GEMINI_CACHE_KEY='codeghost.gemini-cache-objects.v1';
export interface GeminiCacheObject {
  id:string; routeDigest:string; endpointId:string; providerId:string; model:string; displayName:string;
  prefixDigest:string; tokens:number; createdAt:number; expiresAt?:number; name?:string;
  state:'creating'|'active'|'updating'|'deleting'|'unknown'|'released'|'expired';
  bound:boolean;
  templateDigest?:string;
}
export interface GeminiCacheState {revision:1;objects:GeminiCacheObject[]}
const objectName=/^cachedContents\/[a-zA-Z0-9_-]{1,160}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const digest=/^[a-f0-9]{64}$/;
const count=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>=0;
const label=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=256&&Array.from(value).every(character=>character.charCodeAt(0)>=32);

export function geminiCacheRoute(endpoint:GeminiCacheEndpoint,model:string) {
  const url=new URL(endpoint.baseUrl);
  if(!['gemini-content-image','gemini-text'].includes(endpoint.shape)||url.origin!=='https://generativelanguage.googleapis.com'||url.pathname!=='/v1beta'
    ||url.search||url.hash||url.username||url.password||!endpoint.enabled||!endpoint.models.includes(model)||!/^gemini-[a-zA-Z0-9._-]{1,140}$/.test(model))
    throw new Error('显式缓存只用于已保存的Google原生Gemini接口；当前路由不适用');
  const providerId=endpoint.providerId||'gen::'+endpoint.id;
  return {base:url.origin+url.pathname,providerId,routeDigest:verificationDigest(JSON.stringify([endpoint.id,providerId,model,url.href,endpoint.shape]))};
}
export function restoreGeminiCacheState(raw:string|null):GeminiCacheState {
  if(raw===null)return {revision:1,objects:[]};
  if(raw.length>256*1024)throw new Error('缓存对象记录超过容量，原记录保留');
  const value=JSON.parse(raw) as GeminiCacheState,seen=new Set<string>();
  if(value?.revision!==1||!Array.isArray(value.objects)||value.objects.length>128)throw new Error('缓存对象记录损坏，未自动清空');
  const objects=value.objects.map(item=>{
    if(!item||!uuid.test(item.id)||seen.has(item.id)||!digest.test(item.routeDigest)||!digest.test(item.prefixDigest)
      ||![item.endpointId,item.providerId,item.model,item.displayName].every(label)||item.displayName!=='codeghost-'+item.id
      ||!count(item.tokens)||!count(item.createdAt)||item.expiresAt!==undefined&&!count(item.expiresAt)
      ||item.templateDigest!==undefined&&(typeof item.templateDigest!=='string'||!digest.test(item.templateDigest))
      ||item.name!==undefined&&!objectName.test(item.name)||typeof item.bound!=='boolean'
      ||!['creating','active','updating','deleting','unknown','released','expired'].includes(item.state)
      ||item.bound&&item.state!=='active')throw new Error('缓存对象状态不完整，先核对原记录');
    seen.add(item.id);
    return Object.fromEntries(['id','routeDigest','endpointId','providerId','model','displayName','prefixDigest','tokens','createdAt','expiresAt','name','state','bound','templateDigest']
      .filter(key=>item[key as keyof GeminiCacheObject]!==undefined).map(key=>[key,item[key as keyof GeminiCacheObject]])) as unknown as GeminiCacheObject;
  });
  return {revision:1,objects};
}
export function geminiCacheMetadata(raw:unknown,expected:Pick<GeminiCacheObject,'model'|'displayName'>):{name:string;tokens:number;expiresAt:number} {
  if(!raw||typeof raw!=='object')throw new Error('缓存服务未返回可核对的对象身份');
  const value=raw as Record<string,unknown>,usage=value.usageMetadata as Record<string,unknown>|undefined;
  const expiry=typeof value.expireTime==='string'?Date.parse(value.expireTime):NaN;
  if(typeof value.name!=='string'||!objectName.test(value.name)||value.model!=='models/'+expected.model||value.displayName!==expected.displayName
    ||!count(usage?.totalTokenCount)||!count(expiry))throw new Error('远端缓存身份、模型或期限不符，结果待核对');
  return {name:value.name,tokens:usage!.totalTokenCount as number,expiresAt:expiry};
}
export function activeGeminiCache(state:GeminiCacheState,endpoint:GeminiCacheEndpoint,model:string,now=Date.now()):GeminiCacheObject|undefined {
  if(!['gemini-content-image','gemini-text'].includes(endpoint.shape))return;
  let route:ReturnType<typeof geminiCacheRoute>;try{route=geminiCacheRoute(endpoint,model);}catch{return;}
  const bound=state.objects.filter(item=>item.routeDigest===route.routeDigest&&item.bound);
  if(endpoint.shape==='gemini-text'&&bound.some(item=>item.state!=='active'||!item.name||(item.expiresAt??0)<=now+30000))
    throw new Error('GEMINI_CACHE_EXPIRED: 已绑定的文本缓存不可用，请停止绑定或核对期限；本次未发送');
  const rows=bound.filter(item=>item.state==='active'&&item.name&&(item.expiresAt??0)>now+30000);
  if(rows.length>1)throw new Error('同一路由存在多个缓存绑定，请先核对');
  return rows[0]?{...rows[0]}:undefined;
}
