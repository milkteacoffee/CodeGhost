import { providerFetch } from './chat';
import { getModelCredential } from './keyring';
import { assertFreshGlobalUsageBudget } from './usageBudget';
import { assertUnboundedUsageRequest } from './usageReservations';
import { geminiCacheRoute,type GeminiCacheEndpoint } from './geminiCacheState';
import { abortable } from './requestDeadline';

/** 只请求已核Google同源路径，不接收任意URL、认证头或重试指令。 */
export async function geminiCacheRequest(endpoint:GeminiCacheEndpoint,model:string,path:string,method:'GET'|'POST'|'PATCH'|'DELETE',body:unknown,signal?:AbortSignal):Promise<unknown> {
  if(!/^\/(?:models\/gemini-[a-zA-Z0-9._-]+:countTokens|cachedContents(?:\/[a-zA-Z0-9_-]+)?)(?:\?(?:pageSize=100(?:&pageToken=[a-zA-Z0-9%_.~-]+)?|updateMask=ttl))?$/.test(path))
    throw new Error('缓存服务请求路径未获准');
  const route=geminiCacheRoute(endpoint,model);
  signal?.throwIfAborted();
  if(method==='POST'||method==='PATCH'){
    await assertFreshGlobalUsageBudget(signal);await assertUnboundedUsageRequest(signal,'显式缓存的服务存储费用');
  }
  const key=await getModelCredential(route.providerId);if(!key)throw new Error('当前缓存路由没有凭据，未发送请求');
  const deadline=AbortSignal.timeout(30000),requestSignal=signal?AbortSignal.any([signal,deadline]):deadline;
  const response=await providerFetch(route.base+path,{method,headers:{'x-goog-api-key':key,'Content-Type':'application/json'},
    ...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:requestSignal,redirect:'error',credentials:'omit'},
    {replay:false,timeoutMs:31000,trace:{providerId:route.providerId,model,protocol:'gemini-cache'}});
  if(response.status===404){await response.body?.cancel();return {notFound:true};}
  if(!response.ok){await response.body?.cancel();throw new Error('API_'+response.status+': 缓存服务请求未完成；响应正文未写入记录，不自动重试');}
  if(method==='DELETE'){await response.body?.cancel();return {};}
  const reader=response.body?.getReader();if(!reader)throw new Error('缓存服务未返回对象');
  const chunks:Uint8Array[]=[];let size=0;
  try{
    while(true){requestSignal.throwIfAborted();const row=await abortable(reader.read(),requestSignal);if(row.done)break;size+=row.value.length;if(size>2*1024*1024)throw new Error('缓存服务响应超过2MiB');chunks.push(row.value);}
    const all=new Uint8Array(size);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.length;}
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all));
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
