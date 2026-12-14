import { compareExchangePersistentItem, flushPersistentKv, persistentStorage, readPersistentItem, reportPersistenceIssue } from './persistentKv';
import { geminiCacheEndpoints } from './geminiCacheRoutes';
import type {GeminiCacheEndpoint} from './geminiCacheState';
import {freezeGeminiTemplate,geminiTemplateDigest,type GeminiCacheTemplate} from './geminiCacheTemplate';
import { verificationDigest } from './verificationIdentity';
import { recordUsage } from './usageLedger';
import { assertUnboundedUsageRequest } from './usageReservations';
import { geminiCacheRequest } from './geminiCacheClient';
import { activeGeminiCache, GEMINI_CACHE_KEY, geminiCacheMetadata, geminiCacheRoute, restoreGeminiCacheState, type GeminiCacheObject, type GeminiCacheState } from './geminiCacheState';

interface CachePrice {storagePerMillionHour:number;writePerMillion:number}
export interface GeminiCachePlan {operation:'create'|'renew';endpoint:GeminiCacheEndpoint;model:string;id:string;text?:string;tokens:number;ttlSeconds:number;estimate:number;price:CachePrice;expected?:GeminiCacheObject;template?:GeminiCacheTemplate}
interface Dependencies {
  request:typeof geminiCacheRequest;
  read:()=>Promise<string|null>;
  write:(expected:string|null,next:string)=>Promise<boolean>;
  current:()=>GeminiCacheEndpoint[];
  budget:(signal?:AbortSignal)=>Promise<void>;
  account:(plan:GeminiCachePlan,outcome:'success'|'failure'|'cancelled',attemptId:string)=>void;
  now:()=>number;
}
const finite=(value:number)=>Number.isFinite(value)&&value>=0&&value<=1e9;
function quote(tokens:number,ttlSeconds:number,price:CachePrice,write:boolean) {
  if(!Number.isSafeInteger(tokens)||tokens<1||tokens>2000000||!Number.isSafeInteger(ttlSeconds)||ttlSeconds<300||ttlSeconds>3600
    ||!finite(price.storagePerMillionHour)||!finite(price.writePerMillion))throw new Error('需明确300至3600秒期限与CNY写入／每小时存储单价，不按未知价免费');
  return tokens/1e6*(price.storagePerMillionHour*ttlSeconds/3600+(write?price.writePerMillion:0));
}
const signature=(value:GeminiCacheObject)=>JSON.stringify(value);

/** 持久写前记录、单次明确确认、原子状态转换；失败只读核对，绝不自动重发创建或续期。 */
export function createGeminiCacheService(deps:Dependencies) {
  const plans=new WeakSet<GeminiCachePlan>(),approved=new WeakSet<GeminiCachePlan>();
  const route=(endpoint:GeminiCacheEndpoint,model:string)=>{
    const expected=geminiCacheRoute(endpoint,model),current=deps.current().find(item=>item.id===endpoint.id);
    if(!current||geminiCacheRoute(current,model).routeDigest!==expected.routeDigest)throw new Error('缓存连接已改变，先保存当前配置并重新准备');
    return expected;
  };
  const change=async(update:(state:GeminiCacheState)=>void)=>{
    for(let attempt=0;attempt<8;attempt++){
      const raw=await deps.read(),state=restoreGeminiCacheState(raw);update(state);
      const next=JSON.stringify(restoreGeminiCacheState(JSON.stringify(state)));
      if(await deps.write(raw,next))return state;
    }throw new Error('缓存状态并发更新冲突，未自动重复外部请求');
  };
  const replace=async(previous:GeminiCacheObject,next:GeminiCacheObject)=>change(state=>{
    const index=state.objects.findIndex(item=>item.id===previous.id);
    if(index<0||signature(state.objects[index])!==signature(previous))throw new Error('缓存状态已在其他窗口变化，先重新读取');
    state.objects[index]=next;
  });
  return {
    async list(){return restoreGeminiCacheState(await deps.read()).objects;},
    async prepareCreate(endpoint:GeminiCacheEndpoint,model:string,text:string,ttlSeconds:number,price:CachePrice,signal?:AbortSignal,template?:GeminiCacheTemplate):Promise<GeminiCachePlan>{
      route(endpoint,model);if(!text.trim()||text.length>512*1024)throw new Error('缓存前缀须为1至524288个字符，内容只由用户明确填写');
      if(template!==undefined&&endpoint.shape!=='gemini-text')throw new Error('缓存系统／工具模板仅用于明确选择的原生文本连接');
      const frozen=endpoint.shape==='gemini-text'?freezeGeminiTemplate(template??{}):undefined;
      quote(1,ttlSeconds,price,true);await deps.budget(signal);signal?.throwIfAborted();
      const contents=[{role:'user',parts:[{text}]}];
      const counted=await deps.request(endpoint,model,'/models/'+model+':countTokens','POST',frozen?{generateContentRequest:{model:'models/'+model,contents,...frozen}}:{contents},signal) as {totalTokens?:number};
      const tokens=counted.totalTokens!,estimate=quote(tokens,ttlSeconds,price,true);
      const plan:GeminiCachePlan={operation:'create',endpoint:structuredClone(endpoint),model,id:crypto.randomUUID(),text,tokens,ttlSeconds,estimate,price:{...price},...(frozen?{template:frozen}:{})};
      Object.freeze(plan.price);Object.freeze(plan.endpoint);Object.freeze(plan);plans.add(plan);return plan;
    },
    async prepareRenew(endpoint:GeminiCacheEndpoint,model:string,id:string,ttlSeconds:number,price:CachePrice):Promise<GeminiCachePlan>{
      const binding=route(endpoint,model),current=restoreGeminiCacheState(await deps.read()).objects.find(item=>item.id===id&&item.routeDigest===binding.routeDigest);
      if(!current||current.state!=='active'||!current.name||(current.expiresAt??0)<=deps.now())throw new Error('只有已核对且未到期的缓存可以续期');
      const plan:GeminiCachePlan={operation:'renew',endpoint:structuredClone(endpoint),model,id,tokens:current.tokens,ttlSeconds,price:{...price},
        estimate:quote(current.tokens,ttlSeconds,price,false),expected:{...current}};
      Object.freeze(plan.price);Object.freeze(plan.endpoint);Object.freeze(plan.expected);Object.freeze(plan);plans.add(plan);return plan;
    },
    approve(plan:GeminiCachePlan){if(!plans.has(plan))throw new Error('缓存确认已失效');approved.add(plan);return plan;},
    async execute(plan:GeminiCachePlan,signal?:AbortSignal){
      if(!plans.delete(plan)||!approved.delete(plan))throw new Error('创建或续期必须逐次确认，未请求服务');
      const binding=route(plan.endpoint,plan.model);await deps.budget(signal);signal?.throwIfAborted();
      const attemptId=crypto.randomUUID();
      const before:GeminiCacheObject=plan.expected??{id:plan.id,routeDigest:binding.routeDigest,endpointId:plan.endpoint.id,providerId:binding.providerId,
        model:plan.model,displayName:'codeghost-'+plan.id,prefixDigest:verificationDigest(plan.text!),tokens:plan.tokens,createdAt:deps.now(),state:'creating',bound:false,
        ...(plan.template?{templateDigest:geminiTemplateDigest(plan.template)}:{})};
      const pending:GeminiCacheObject={...before,state:plan.operation==='create'?'creating':'updating',bound:false};
      if(plan.expected)await replace(plan.expected,pending);
      else await change(state=>{if(state.objects.length>=128)throw new Error('缓存对象记录已满，先核对并导出，不能丢弃在途记录');if(state.objects.some(item=>item.id===plan.id))throw new Error('创建身份已经使用，先核对远端');state.objects.push(pending);});
      let sent=false;
      try{
        signal?.throwIfAborted();route(plan.endpoint,plan.model);sent=true;
        const raw=await deps.request(plan.endpoint,plan.model,plan.operation==='create'?'/cachedContents':'/'+before.name+'?updateMask=ttl',
          plan.operation==='create'?'POST':'PATCH',plan.operation==='create'?{model:'models/'+plan.model,displayName:before.displayName,contents:[{role:'user',parts:[{text:plan.text}]}],
            ...(plan.template??{}),ttl:plan.ttlSeconds+'s'}:{ttl:plan.ttlSeconds+'s'},signal);
        const remote=geminiCacheMetadata(raw,before);
        if(plan.operation==='renew'&&remote.name!==before.name)throw new Error('续期返回了其他对象，保持待核对');
        if(remote.tokens!==plan.tokens)throw new Error('实际缓存Token数与确认计数不同，费用与绑定待核对');
        if(remote.expiresAt>deps.now()+plan.ttlSeconds*1000+30000)throw new Error('远端保留期限超过本次确认，状态与费用待核对');
        const next:GeminiCacheObject={...pending,...remote,state:remote.expiresAt>deps.now()?'active':'expired',bound:false};
        await replace(pending,next);deps.account(plan,'success',attemptId);return next;
      }catch(error){
        try{await replace(pending,{...pending,state:sent?'unknown':plan.expected?.state??'released',bound:false});}catch{/* 原写前记录保留，不能伪造恢复成功。 */}
        if(sent)deps.account(plan,signal?.aborted?'cancelled':'failure',attemptId);throw error;
      }
    },
    async reconcile(endpoint:GeminiCacheEndpoint,model:string,id:string,signal?:AbortSignal){
      const binding=route(endpoint,model),before=restoreGeminiCacheState(await deps.read()).objects.find(item=>item.id===id&&item.routeDigest===binding.routeDigest);
      if(!before)throw new Error('缓存对象不属于此连接');
      let raw:unknown;
      if(before.name)raw=await deps.request(endpoint,model,'/'+before.name,'GET',undefined,signal);
      else{
        const matches:unknown[]=[];let pageToken:string|undefined;
        for(let page=0;page<10;page++){
          const result=await deps.request(endpoint,model,'/cachedContents?pageSize=100'+(pageToken?'&pageToken='+encodeURIComponent(pageToken):''),'GET',undefined,signal) as {cachedContents?:Array<{displayName?:string;model?:string}>;nextPageToken?:string};
          if(result.cachedContents!==undefined&&!Array.isArray(result.cachedContents))throw new Error('缓存目录格式不完整');
          matches.push(...(result.cachedContents??[]).filter(item=>item.displayName===before.displayName&&item.model==='models/'+model));
          pageToken=result.nextPageToken;if(!pageToken)break;if(page===9)throw new Error('缓存目录超过1000项，不能断言未找到对象');
        }
        if(matches.length!==1)throw new Error(matches.length?'远端对象身份重复，需人工核对':'暂未找到创建对象；原操作仍待核对，不会自动重发');
        raw=matches[0];
      }
      const missing=raw&&typeof raw==='object'&&(raw as {notFound?:unknown}).notFound===true;
      const metadata=missing?undefined:geminiCacheMetadata(raw,before);
      const state:GeminiCacheObject['state']=missing?'released':metadata!.expiresAt<=deps.now()?'expired':'active';
      const next:GeminiCacheObject={...before,...metadata,state,bound:state==='active'&&before.bound};await replace(before,next);return next;
    },
    async release(endpoint:GeminiCacheEndpoint,model:string,id:string,signal?:AbortSignal){
      const binding=route(endpoint,model),before=restoreGeminiCacheState(await deps.read()).objects.find(item=>item.id===id&&item.routeDigest===binding.routeDigest);
      if(!before?.name||!['active','expired','unknown'].includes(before.state))throw new Error('先核对远端对象身份再释放');
      const pending:GeminiCacheObject={...before,state:'deleting',bound:false};await replace(before,pending);
      try{await deps.request(endpoint,model,'/'+before.name,'DELETE',undefined,signal);const next:GeminiCacheObject={...pending,state:'released'};await replace(pending,next);return next;}
      catch(error){try{await replace(pending,{...pending,state:'unknown'});}catch{}throw error;}
    },
    async forgetReleased(id:string){return change(state=>{const row=state.objects.find(item=>item.id===id);if(!row||row.state!=='released')throw new Error('只能移除已核实释放的本地对象记录');state.objects=state.objects.filter(item=>item.id!==id);});},
    async bind(endpoint:GeminiCacheEndpoint,model:string,id:string,enabled:boolean){
      const binding=route(endpoint,model);
      return change(state=>{
        const row=state.objects.find(item=>item.id===id&&item.routeDigest===binding.routeDigest);
        if(!row||enabled&&(row.state!=='active'||!row.name||(row.expiresAt??0)<=deps.now()+30000))throw new Error('缓存不可绑定，先核对状态或期限');
        for(const item of state.objects)if(item.routeDigest===binding.routeDigest)item.bound=item.id===id&&enabled;
      });
    },
  };
}
export const geminiCacheObjects=createGeminiCacheService({request:geminiCacheRequest,
  read:async()=>{await flushPersistentKv([GEMINI_CACHE_KEY]);return readPersistentItem(GEMINI_CACHE_KEY);},
  write:async(expected,next)=>(await compareExchangePersistentItem(GEMINI_CACHE_KEY,expected,next)).swapped,
  current:geminiCacheEndpoints,budget:signal=>assertUnboundedUsageRequest(signal,'显式缓存的服务存储费用'),now:Date.now,
  account:(plan,outcome,attemptId)=>{const route=geminiCacheRoute(plan.endpoint,plan.model);try{recordUsage({providerId:route.providerId,model:plan.model,probe:false,outcome,durationMs:0,
    mediaCost:outcome==='success'?{amount:plan.estimate,currency:'CNY'}:undefined,
    audit:{attemptId,providerId:route.providerId,model:plan.model,selectedProviderId:route.providerId,selectedModel:plan.model,routeReason:'selected',outcome,retryAttempt:0}},'cache');}catch{reportPersistenceIssue('codeghost.usage-ledger.v1','缓存服务可能已计费，财务记录未完整保存；原对象记录保留，不自动重发。');}},
});
export function currentGeminiCache(endpoint:GeminiCacheEndpoint,model:string){
  try{geminiCacheRoute(endpoint,model);}catch{return;}
  return activeGeminiCache(restoreGeminiCacheState(persistentStorage.getItem(GEMINI_CACHE_KEY)),endpoint,model);
}
export async function readCurrentGeminiCache(endpoint:GeminiCacheEndpoint,model:string){
  try{geminiCacheRoute(endpoint,model);}catch{return;}
  await flushPersistentKv([GEMINI_CACHE_KEY]);await readPersistentItem(GEMINI_CACHE_KEY);
  return currentGeminiCache(endpoint,model);
}
