import {providerFetch} from './chat';
import {buildModelEndpoint} from './providerConfig';
import type {ModelCatalogEntry,ModelCatalogRequest} from './modelCatalogDiscovery';
import {abortable} from './requestDeadline';

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const limit=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>0&&Number(value)<=1000000;
/** 原生目录使用同一受控HTTP传输；分页完整失败时不把第一页冒称完整目录。 */
export async function requestGeminiCatalog(request:ModelCatalogRequest,send=providerFetch):Promise<ModelCatalogEntry[]> {
  const base=buildModelEndpoint(request.baseUrl,'gemini',request.insecureHttpOrigin);
  if(!base||!request.apiKey.trim())throw new Error('CATALOG_INVALID: Gemini原生地址或凭据缺失');
  const signal=AbortSignal.timeout(20000),entries=new Map<string,ModelCatalogEntry>();
  let token='',bytes=0;const seen=new Set<string>();
  for(let page=0;page<8;page++){
    signal.throwIfAborted();
    const url=new URL(base);url.searchParams.set('pageSize','100');if(token)url.searchParams.set('pageToken',token);
    const response=await send(url.href,{method:'GET',headers:{Accept:'application/json',...request.headers,'x-goog-api-key':request.apiKey},
      signal,redirect:'error',credentials:'omit'},{replay:false,insecureHttpOrigin:request.insecureHttpOrigin,timeoutMs:21000});
    if(!response.ok){void response.body?.cancel().catch(()=>{});throw new Error('CATALOG_HTTP_'+response.status+': Gemini目录请求未完成');}
    const reader=response.body?.getReader();if(!reader)throw new Error('CATALOG_INVALID: 缺少目录正文');
    const chunks:Uint8Array[]=[];let size=0;
    try{
      while(true){const result=await abortable(reader.read(),signal);if(result.done)break;
        size+=result.value.length;bytes+=result.value.length;
        if(size>1048576||bytes>8388608)throw new Error('CATALOG_INVALID: Gemini目录超过响应预算');chunks.push(result.value);
      }
    }finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
    const all=new Uint8Array(size);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.length;}
    const raw:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all));
    if(!object(raw)||!Array.isArray(raw.models)||raw.models.length>1000)throw new Error('CATALOG_INVALID: Gemini目录结构无效');
    for(const model of raw.models){
      if(!object(model)||typeof model.name!=='string'||!/^models\/[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(model.name)
        ||!Array.isArray(model.supportedGenerationMethods))throw new Error('CATALOG_INVALID: Gemini模型身份或方法缺失');
      if(!model.supportedGenerationMethods.includes('generateContent'))continue;
      const entry:ModelCatalogEntry={id:model.name.slice(7),capabilities:{
        ...(limit(model.inputTokenLimit)?{contextTokens:model.inputTokenLimit}:{}),
        ...(limit(model.outputTokenLimit)?{maxOutputTokens:model.outputTokenLimit}:{})}};
      const previous=entries.get(entry.id);if(previous&&JSON.stringify(previous)!==JSON.stringify(entry))throw new Error('CATALOG_INVALID: Gemini重复模型元数据冲突');
      entries.set(entry.id,entry);
    }
    if(raw.nextPageToken===undefined||raw.nextPageToken==='')return [...entries.values()];
    if(typeof raw.nextPageToken!=='string'||raw.nextPageToken.length>4096||seen.has(raw.nextPageToken))throw new Error('CATALOG_INVALID: Gemini分页身份无效或重复');
    token=raw.nextPageToken;seen.add(token);
  }
  throw new Error('CATALOG_INCOMPLETE: Gemini目录超过8页，未把局部目录当完整结果');
}
