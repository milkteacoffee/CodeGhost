import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPersistentKvFixture} from './persistent-kv-fixture';
import {GEMINI_CACHE_KEY,geminiCacheRoute,type GeminiCacheObject} from '../api/geminiCacheState';
import {verificationDigest} from '../api/verificationIdentity';
const disk=new Map<string,string>(),storage=new Map<string,string>();
let writes=0;
Object.assign(globalThis,{localStorage:{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)},
  window:{__CODEGHOST_TEST__:true,dispatchEvent:()=>true,__TAURI_INTERNALS__:{invoke:createPersistentKvFixture(async(command,args)=>{
    if(command==='get_api_key')return 'synthetic-generation-key';
    if(command==='path_exists')return {success:true,data:false};
    if(command==='write_binary_file'){writes++;return {success:true,data:{path:args?.path,bytes:68,sha256:'synthetic'}};}
    if(command==='write_file'){writes++;return {success:true};}
    throw new Error('unexpected synthetic IPC '+command);
  },disk)}}});
const {saveGenerationEndpoints}=await import('../api/generation/registry');
const {prepareGenerationCall,approveGenerationPlan,executeGenerationCall}=await import('../api/generation/pipeline');
const {persistentStorage,flushPersistentKv}=await import('../api/persistentKv');
const endpoint={id:'synthetic-gemini-cache',providerId:'synthetic-google',label:'synthetic',kind:'image' as const,shape:'gemini-content-image' as const,
  baseUrl:'https://generativelanguage.googleapis.com/v1beta',models:['gemini-2.5-flash-image'],enabled:true,verified:false as const};
const id=crypto.randomUUID(),model=endpoint.models[0],route=geminiCacheRoute(endpoint,model);
const row:GeminiCacheObject={id,routeDigest:route.routeDigest,endpointId:endpoint.id,providerId:route.providerId,model,displayName:'codeghost-'+id,
  prefixDigest:verificationDigest('synthetic cached prefix'),tokens:2048,createdAt:Date.now(),expiresAt:Date.now()+3600000,name:'cachedContents/fixture',state:'active',bound:true};
const call={name:'generate_image',arguments:{path:'assets/synthetic.png',prompt:'synthetic image',endpoint_id:endpoint.id,model}};
const bodies:Record<string,unknown>[]=[];
globalThis.fetch=async(url,init)=>{
  assert.equal(String(url),'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent');
  bodies.push(JSON.parse(String(init?.body)));
  return Response.json({candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='}}]}}],
    usageMetadata:{promptTokenCount:2060,cachedContentTokenCount:2048,candidatesTokenCount:12}});
};
async function setup(bound=true){saveGenerationEndpoints([endpoint]);persistentStorage.setItem(GEMINI_CACHE_KEY,JSON.stringify({revision:1,objects:[{...row,bound}]}));await flushPersistentKv();}
test('真实生成计划明确缓存身份，出站仅引用对象且不重复发送已缓存前缀',async()=>{
  await setup();const plan=prepareGenerationCall(call);assert.equal(plan.items[0].cachedContent,row.name);assert.match(plan.summary,/缓存前缀/);
  const result=await executeGenerationCall(call,{workspacePath:'D:/synthetic',approval:approveGenerationPlan(plan)});
  assert.equal(result.success,true,JSON.stringify(result));assert.equal(bodies.length,1);assert.equal(bodies[0].cachedContent,row.name);
  assert.ok(!JSON.stringify(bodies[0]).includes('synthetic cached prefix'));assert.ok(writes>0);
});
test('审批后绑定改变或过期在请求和文件写入前阻断，不自动退回其他付费路由',async()=>{
  for(const change of [{bound:false},{expiresAt:Date.now()-1}]){
    await setup();const plan=approveGenerationPlan(prepareGenerationCall(call));
    persistentStorage.setItem(GEMINI_CACHE_KEY,JSON.stringify({revision:1,objects:[{...row,...change}]}));await flushPersistentKv();
    const count=bodies.length,before=writes,result=await executeGenerationCall(call,{workspacePath:'D:/synthetic',approval:plan});
    assert.equal(result.success,false);assert.match(result.error??'',/缓存/);assert.equal(bodies.length,count);assert.equal(writes,before);
  }
});
