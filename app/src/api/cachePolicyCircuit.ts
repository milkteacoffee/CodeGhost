import {flushPersistentKv,persistentStorage,readPersistentItem,updatePersistentItem} from './persistentKv';
import {parseModelCachePolicy,type CachePolicyAudit} from './modelCachePolicy';
import {isTauri} from './keyring';

export const CACHE_POLICY_CIRCUIT_KEY='codeghost.cache-policy-circuit.v1';
const MAX_ENTRIES=128,PAUSE_MS=24*60*60*1000;
interface Entry {id:string;until:number;failures:number}
interface State {revision:1;entries:Entry[];globalUntil?:number}
const localPaused=new Map<string,number>();
let localUnavailableUntil=0;
const validCount=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const validId=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}:[a-f0-9]{64}$/.test(value);
function localStatus(id:string):'open'|'unavailable'|undefined {
  const now=Date.now();
  if(localUnavailableUntil>now)return 'unavailable';
  if((localPaused.get(id)??0)>now)return 'open';
  localPaused.delete(id);
}

export function cachePolicyCircuitId(policy:unknown):string|undefined {
  const value=parseModelCachePolicy(policy);
  return value?.enabled&&value.namespace&&value.routeBinding?value.namespace.toLowerCase()+':'+value.routeBinding:undefined;
}
export function parseCachePolicyCircuit(raw:string|null):State {
  if(raw===null)return {revision:1,entries:[]};
  if(raw.length>64*1024)throw new Error('CACHE_CIRCUIT_INVALID');
  const value=JSON.parse(raw) as State,seen=new Set<string>();
  if(!value||value.revision!==1||!Array.isArray(value.entries)||value.entries.length>MAX_ENTRIES
    ||value.globalUntil!==undefined&&!validCount(value.globalUntil))throw new Error('CACHE_CIRCUIT_INVALID');
  const entries=value.entries.map(row=>{
    if(!row||!validId(row.id)||seen.has(row.id)||!validCount(row.until)||!validCount(row.failures)||row.failures<1||row.failures>100000)throw new Error('CACHE_CIRCUIT_INVALID');
    seen.add(row.id);return {id:row.id,until:row.until,failures:row.failures};
  });
  return {revision:1,entries,...(value.globalUntil!==undefined?{globalUntil:value.globalUntil}:{})};
}
export function pausedCachePolicyCircuit(state:State,id:string,now=Date.now()):boolean {
  return (state.globalUntil??0)>now||state.entries.some(row=>row.id===id&&row.until>now);
}
export function appendCachePolicyPause(state:State,id:string,now=Date.now()):State {
  if(!validId(id)||!validCount(now)||!validCount(now+PAUSE_MS))throw new Error('CACHE_CIRCUIT_INVALID');
  const entries=state.entries.filter(row=>row.until>now).map(row=>({...row}));
  const found=entries.find(row=>row.id===id);
  if(found){found.until=now+PAUSE_MS;found.failures=Math.min(100000,found.failures+1);}
  else if(entries.length>=MAX_ENTRIES)return {revision:1,entries,globalUntil:Math.max(state.globalUntil??0,now+PAUSE_MS)};
  else entries.push({id,until:now+PAUSE_MS,failures:1});
  return {revision:1,entries,...((state.globalUntil??0)>now?{globalUntil:state.globalUntil}:{})};
}
export function getCachePolicyCircuit(policy:unknown):'closed'|'open'|'unavailable' {
  const id=cachePolicyCircuitId(policy);if(!id)return 'closed';
  const local=localStatus(id);if(local)return local;
  try{return pausedCachePolicyCircuit(parseCachePolicyCircuit(isTauri()?persistentStorage.getItem(CACHE_POLICY_CIRCUIT_KEY):localStorage.getItem(CACHE_POLICY_CIRCUIT_KEY)),id)?'open':'closed';}
  catch{return 'unavailable';}
}
async function bounded<T>(promise:Promise<T>):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('CACHE_CIRCUIT_TIMEOUT')),250);})]);}
  finally{if(timer!==undefined)clearTimeout(timer);}
}
export async function readCachePolicyCircuit(policy:unknown):Promise<'closed'|'open'|'unavailable'> {
  const id=cachePolicyCircuitId(policy);if(!id)return 'closed';
  const local=localStatus(id);if(local)return local;
  try{return pausedCachePolicyCircuit(parseCachePolicyCircuit(isTauri()?await bounded(readPersistentItem(CACHE_POLICY_CIRCUIT_KEY)):localStorage.getItem(CACHE_POLICY_CIRCUIT_KEY)),id)?'open':'closed';}
  catch{return 'unavailable';}
}
/** 只暂停附加参数，不修改费用账本或模型健康；保存失败仍先在本进程停用。 */
export async function suspendCachePolicyCircuit(id:string):Promise<'stored'|'not-stored'> {
  if(!validId(id))return 'not-stored';
  const now=Date.now();
  for(const [key,until] of localPaused)if(until<=now)localPaused.delete(key);
  if(localPaused.size>=MAX_ENTRIES)localUnavailableUntil=now+PAUSE_MS;else localPaused.set(id,now+PAUSE_MS);
  try{
    updatePersistentItem(CACHE_POLICY_CIRCUIT_KEY,raw=>JSON.stringify(appendCachePolicyPause(parseCachePolicyCircuit(raw),id,now)));
    await bounded(flushPersistentKv([CACHE_POLICY_CIRCUIT_KEY]));return 'stored';
  }catch{return 'not-stored';}
}
export function cachePolicyParameter(raw:unknown):string|undefined {
  if(typeof raw!=='string'||raw.length>128||!/^[a-z0-9_.[\]]+$/.test(raw))return;
  if(['prompt_cache_key','prompt_cache_retention','cache_control','prompt_cache_breakpoint'].some(key=>raw===key||raw.startsWith(key+'.')))return raw;
  if(raw==='prompt_cache_options'||raw.startsWith('prompt_cache_options.'))return raw;
  const tokens=raw.replaceAll('[','.').replaceAll(']','').split('.');
  return ['system','messages','input','tools','instructions'].includes(tokens[0])&&(tokens.includes('cache_control')||tokens.includes('prompt_cache_breakpoint'))?raw:undefined;
}
export function isCachePolicyParameterFailure(audit:CachePolicyAudit,status:number,parameter:unknown):boolean {
  const name=cachePolicyParameter(parameter);
  if(!name||![400,422].includes(status)||audit.state!=='applied')return false;
  const canonical=name.replace(/\[(\d+)\]/g,'.$1');
  return (audit.parameters??[]).some(path=>path===canonical||canonical.startsWith(path+'.'));
}
