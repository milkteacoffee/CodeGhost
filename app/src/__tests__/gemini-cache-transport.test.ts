import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPersistentKvFixture} from './persistent-kv-fixture';
import type {GenerationEndpoint} from '../api/generation/types';
const disk=new Map<string,string>(),storage=new Map<string,string>();
Object.assign(globalThis,{localStorage:{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)},
  window:{__CODEGHOST_TEST__:true,__TAURI_INTERNALS__:{invoke:createPersistentKvFixture(async(command)=>{
    if(command==='get_api_key')return 'synthetic-cache-key';throw new Error('synthetic unexpected command');
  },disk)}}});
const {geminiCacheRequest}=await import('../api/geminiCacheClient');
const {persistentStorage}=await import('../api/persistentKv');
const {UsageBudgetExceeded}=await import('../api/usageBudget');
const endpoint:GenerationEndpoint={id:'cache-fixture',providerId:'synthetic-google',label:'synthetic',kind:'image',shape:'gemini-content-image',
  baseUrl:'https://generativelanguage.googleapis.com/v1beta',models:['gemini-2.5-flash-image'],enabled:true,verified:false};
test('真实请求包装只使用官方同源字段、认证头与不重试合同；错误正文不外泄',async()=>{
  const requests:Array<{url:string;init?:RequestInit}>=[];
  globalThis.fetch=async(url,init)=>{requests.push({url:String(url),init});return Response.json({totalTokens:2048});};
  assert.deepEqual(await geminiCacheRequest(endpoint,endpoint.models[0],'/models/gemini-2.5-flash-image:countTokens','POST',{contents:[]}),{totalTokens:2048});
  assert.equal(requests.length,1);assert.equal(requests[0].url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:countTokens');
  assert.equal(new Headers(requests[0].init?.headers).get('x-goog-api-key'),'synthetic-cache-key');assert.equal(requests[0].init?.redirect,'error');
  globalThis.fetch=async()=>{requests.push({url:'error'});return new Response('synthetic-private-upstream',{status:429});};
  await assert.rejects(geminiCacheRequest(endpoint,endpoint.models[0],'/cachedContents','POST',{}),error=>error instanceof Error&&/API_429/.test(error.message)&&!error.message.includes('private-upstream'));
  assert.equal(requests.length,2);
  await assert.rejects(geminiCacheRequest(endpoint,endpoint.models[0],'https://evil.example','GET',undefined));assert.equal(requests.length,2);
});
test('有限额度阻止创建和续期但不阻止只读核对与释放，0预算不按无限',async()=>{
  persistentStorage.setItem('codeghost.usage-budget.v1',JSON.stringify({daily:0}));let calls=0;
  globalThis.fetch=async()=>{calls++;return Response.json({});};
  for(const method of ['POST','PATCH'] as const)await assert.rejects(geminiCacheRequest(endpoint,endpoint.models[0],'/cachedContents/fixture',method,{}),UsageBudgetExceeded);
  assert.equal(calls,0);
  await geminiCacheRequest(endpoint,endpoint.models[0],'/cachedContents/fixture','GET',undefined);
  await geminiCacheRequest(endpoint,endpoint.models[0],'/cachedContents/fixture','DELETE',undefined);assert.equal(calls,2);
});
