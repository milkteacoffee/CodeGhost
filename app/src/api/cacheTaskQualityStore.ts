import {compareExchangePersistentItem,flushPersistentKv,readPersistentItem,reportPersistenceIssue} from './persistentKv';
import {CACHE_TASK_QUALITY_KEY,appendCacheTask,observeCacheTaskRequest,restoreCacheTaskState,evaluateCacheTaskGuard,cacheTaskInitialDigest,cacheTaskVerification,
  type CacheTaskState,type CacheTaskRoute} from './cacheTaskQuality';
import type {WorkspaceCodeVersion} from './workspaceVersion';
import type {VerificationRecord} from '../data/types';

interface Dependencies {read:()=>Promise<string|null>;write:(expected:string|null,next:string)=>Promise<boolean>;now:()=>number;warn:()=>void}
export function createCacheTaskQualityStore(deps:Dependencies){
  async function change<T>(update:(state:CacheTaskState)=>T):Promise<T>{
    for(let attempt=0;attempt<8;attempt++){const raw=await deps.read(),state=restoreCacheTaskState(raw),result=update(state);
      const next=JSON.stringify(restoreCacheTaskState(JSON.stringify(state)));if(await deps.write(raw,next))return result;
    }throw new Error('CACHE_TASK_QUALITY_CONFLICT');
  }
  return {
    async start(workspace:string,version:WorkspaceCodeVersion|undefined){
      const initialDigest=cacheTaskInitialDigest(workspace,version);if(!initialDigest)return;
      const id=crypto.randomUUID(),startedAt=deps.now();
      try{await change(state=>{Object.assign(state,appendCacheTask(state,{id,initialDigest,startedAt,mixed:false,requests:0,outcome:'pending'},startedAt));});}
      catch{deps.warn();return;}
      let closed=false,unavailable=false;
      return {id,
        async prepare(route:CacheTaskRoute){
          if(closed||unavailable)return 'task-state-unavailable' as const;
          try{return await change(state=>{
            const index=state.receipts.findIndex(row=>row.id===id&&row.outcome==='pending');if(index<0)throw new Error('CACHE_TASK_QUALITY_MISSING');
            const before=state.receipts[index],row=observeCacheTaskRequest(before,route),decision=evaluateCacheTaskGuard(state,row,deps.now());
            state.receipts[index]=decision==='task-validation'||decision==='task-evidence'?observeCacheTaskRequest(before,{...route,applied:false,cycleId:undefined}):row;
            return decision;
          });}catch{unavailable=true;deps.warn();return 'task-state-unavailable' as const;}
        },
        async finish(record:VerificationRecord|undefined,current:WorkspaceCodeVersion|undefined,cancelled=false,mixed=false){
          if(closed)return;closed=true;
          try{await change(state=>{
            const index=state.receipts.findIndex(row=>row.id===id&&row.outcome==='pending');if(index<0)throw new Error('CACHE_TASK_QUALITY_MISSING');
            const result=cancelled?{outcome:'cancelled' as const}:cacheTaskVerification(record,current,workspace);
            const previous=state.receipts[index],endedAt=deps.now();if(endedAt<previous.startedAt)throw new Error('CACHE_TASK_QUALITY_CLOCK');
            state.receipts[index]={...previous,...result,endedAt,mixed:previous.mixed||mixed||unavailable};
          });}catch{deps.warn();}
        },
      };
    },
  };
}
export type CacheTaskTracker=NonNullable<Awaited<ReturnType<ReturnType<typeof createCacheTaskQualityStore>['start']>>>;
export const cacheTaskQuality=createCacheTaskQualityStore({
  read:async()=>{await flushPersistentKv([CACHE_TASK_QUALITY_KEY]);return readPersistentItem(CACHE_TASK_QUALITY_KEY);},
  write:async(expected,next)=>(await compareExchangePersistentItem(CACHE_TASK_QUALITY_KEY,expected,next)).swapped,now:Date.now,
  warn:()=>reportPersistenceIssue(CACHE_TASK_QUALITY_KEY,'缓存任务验证观察未完整保存，原记录保留；附加缓存控制暂停，费用和任务验证不变。'),
});
