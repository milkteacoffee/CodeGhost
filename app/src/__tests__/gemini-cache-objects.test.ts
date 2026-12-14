import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createGeminiCacheService} from '../api/geminiCacheObjects';
import {activeGeminiCache,geminiCacheRoute,restoreGeminiCacheState} from '../api/geminiCacheState';
import type {GenerationEndpoint} from '../api/generation/types';

const endpoint:GenerationEndpoint={id:'fixture-google',providerId:'gemini-fixture',kind:'image',shape:'gemini-content-image',label:'synthetic',
  baseUrl:'https://generativelanguage.googleapis.com/v1beta',models:['gemini-2.5-flash-image'],enabled:true,verified:false};
const model=endpoint.models[0],price={storagePerMillionHour:4,writePerMillion:2};
function fixture(){
  const state:{raw:string|null;now:number;current:GenerationEndpoint;block:boolean;failWrite:boolean;requests:Array<{path:string;method:string;body:unknown}>;accounts:Array<{outcome:string;estimate:number}>}=
    {raw:null,now:Date.now(),current:structuredClone(endpoint),block:false,failWrite:false,requests:[],accounts:[]};
  let response:(path:string,method:string,body:unknown)=>Promise<unknown>=async(path,method,body)=>{
    if(path.endsWith(':countTokens'))return {totalTokens:2048};
    const value=body as Record<string,unknown>;
    if(method==='POST')return {name:'cachedContents/fixture',model:'models/'+model,displayName:value.displayName,usageMetadata:{totalTokenCount:2048},expireTime:new Date(state.now+300000).toISOString()};
    throw new Error('synthetic request not configured');
  };
  const service=()=>createGeminiCacheService({read:async()=>state.raw,write:async(expected,next)=>{if(state.failWrite)throw new Error('synthetic storage');if(state.raw!==expected)return false;state.raw=next;return true;},
    current:()=>[state.current],now:()=>state.now,budget:async()=>{if(state.block)throw new Error('synthetic budget');},
    account:(plan,outcome)=>state.accounts.push({outcome,estimate:plan.estimate}),
    request:async(_endpoint,_model,path,method,body)=>{state.requests.push({path,method,body});return response(path,method,body);}});
  return {state,service:service(),restart:service,respond:(value:typeof response)=>{response=value;}};
}
async function create(f:ReturnType<typeof fixture>){const p=await f.service.prepareCreate(endpoint,model,'synthetic stable prefix',300,price);return f.service.execute(f.service.approve(p));}

test('创建先记持久意图、单次确认、默认不绑定，续期与释放都使用同一远端身份',async()=>{
  const f=fixture(),row=await create(f);assert.equal(row.state,'active');assert.equal(row.bound,false);
  assert.ok(f.state.raw&&!f.state.raw.includes('synthetic stable prefix'));assert.equal(f.state.accounts.length,1);assert.equal(f.state.accounts[0].outcome,'success');
  await f.service.bind(endpoint,model,row.id,true);assert.equal(activeGeminiCache(restoreGeminiCacheState(f.state.raw),endpoint,model,f.state.now)?.name,row.name);
  f.respond(async(path,method)=>{const pending=restoreGeminiCacheState(f.state.raw).objects[0];assert.equal(pending.bound,false);
    if(method==='PATCH'){assert.equal(pending.state,'updating');return {...row,model:'models/'+model,usageMetadata:{totalTokenCount:2048},expireTime:new Date(f.state.now+600000).toISOString()};}
    assert.equal(path,'/'+row.name);assert.equal(method,'DELETE');assert.equal(pending.state,'deleting');return {};});
  const renewal=await f.service.prepareRenew(endpoint,model,row.id,600,price);
  assert.ok(renewal.estimate>0&&renewal.estimate<0.01);await f.service.execute(f.service.approve(renewal));
  assert.equal((await f.service.release(endpoint,model,row.id)).state,'released');
  await f.service.forgetReleased(row.id);assert.equal((await f.service.list()).length,0);
  assert.equal(f.state.accounts.length,2,'释放不删除已发生费用');
});
test('新进程可只读核对创建结果未知，不自动重放创建；分页必须核对全部结果',async()=>{
  const f=fixture();f.respond(async(path,method)=>{if(path.endsWith(':countTokens'))return {totalTokens:2048};assert.equal(method,'POST');
    assert.equal(restoreGeminiCacheState(f.state.raw).objects[0].state,'creating');throw new Error('synthetic lost receipt');});
  const plan=await f.service.prepareCreate(endpoint,model,'synthetic prefix',300,price);await assert.rejects(f.service.execute(f.service.approve(plan)),/lost receipt/);
  const before=(await f.service.list())[0];assert.equal(before.state,'unknown');assert.equal(f.state.accounts[0].outcome,'failure');
  const restarted=f.restart();
  f.respond(async(path,method)=>{assert.equal(method,'GET');return path.includes('pageToken')?{cachedContents:[{name:'cachedContents/restored',displayName:before.displayName,model:'models/'+model,
    usageMetadata:{totalTokenCount:2048},expireTime:new Date(f.state.now+200000).toISOString()}]}:{cachedContents:[],nextPageToken:'next'};});
  const restored=await restarted.reconcile(endpoint,model,before.id);assert.equal(restored.state,'active');assert.equal(restored.bound,false);
  assert.equal(f.state.requests.filter(item=>item.method==='POST'&&!item.path.includes('countTokens')).length,1);
  await assert.rejects(restarted.execute(plan),/逐次确认/);
});
test('未确认、预先取消、有限预算、保存失败、路由变化和容量都在副作用前拒绝',async()=>{
  const f=fixture(),plan=await f.service.prepareCreate(endpoint,model,'synthetic',300,price);
  await assert.rejects(f.service.execute(plan),/逐次确认/);
  const cancelled=await f.service.prepareCreate(endpoint,model,'synthetic',300,price);await assert.rejects(f.service.execute(f.service.approve(cancelled),AbortSignal.abort()));
  for(const kind of ['budget','storage','route'] as const){
    const g=fixture(),p=await g.service.prepareCreate(endpoint,model,'synthetic',300,price);
    if(kind==='budget')g.state.block=true;else if(kind==='storage')g.state.failWrite=true;else g.state.current={...endpoint,baseUrl:'https://other.example/v1beta'};
    await assert.rejects(g.service.execute(g.service.approve(p)));assert.equal(g.state.requests.filter(item=>item.path==='/cachedContents').length,0);
  }
  assert.equal(f.state.requests.filter(item=>item.path==='/cachedContents').length,0);
});
test('停机中间状态、404释放、过期失效和损坏原数据保留，不伪造活动对象',async()=>{
  const f=fixture(),row=await create(f);await f.service.bind(endpoint,model,row.id,true);f.state.now+=300000;
  assert.equal(activeGeminiCache(restoreGeminiCacheState(f.state.raw),endpoint,model,f.state.now),undefined);
  f.respond(async()=>({notFound:true}));assert.equal((await f.restart().reconcile(endpoint,model,row.id)).state,'released');
  f.state.raw='synthetic-corrupt';await assert.rejects(f.service.list());assert.equal(f.state.raw,'synthetic-corrupt');
  assert.throws(()=>geminiCacheRoute({...endpoint,baseUrl:'https://generativelanguage.googleapis.com.evil.example/v1beta'},model));
  assert.equal(activeGeminiCache({revision:1,objects:[row]},{...endpoint,baseUrl:'https://explicit-compat.example/v1beta'},model,f.state.now),undefined,
    '未核缓存合同的兼容生成端点仍使用原请求，不自动绑定对象');
});
test('创建成功后持久保存回执失败保留creating意图，费用未知，不重复请求',async()=>{
  const f=fixture();f.respond(async(path,_method,body)=>{if(path.endsWith(':countTokens'))return {totalTokens:2048};f.state.failWrite=true;
    return {name:'cachedContents/one',model:'models/'+model,displayName:(body as {displayName:string}).displayName,usageMetadata:{totalTokenCount:2048},expireTime:new Date(f.state.now+300000).toISOString()};});
  const p=await f.service.prepareCreate(endpoint,model,'synthetic',300,price);await assert.rejects(f.service.execute(f.service.approve(p)),/storage/);
  assert.equal(restoreGeminiCacheState(f.state.raw).objects[0].state,'creating');assert.equal(f.state.accounts[0].outcome,'failure');
  assert.equal(f.state.requests.filter(item=>item.path==='/cachedContents').length,1);
});
test('并发续期不能重用过期状态，非法报价和不完整远端身份拒绝',async()=>{
  const f=fixture(),row=await create(f),p=await f.service.prepareRenew(endpoint,model,row.id,300,price);
  await f.service.bind(endpoint,model,row.id,true);await assert.rejects(f.service.execute(f.service.approve(p)),/其他窗口/);
  await assert.rejects(f.service.prepareCreate(endpoint,model,'synthetic',300,{...price,storagePerMillionHour:NaN}));
  await assert.rejects(f.service.prepareCreate(endpoint,model,'synthetic',99999,price));
  f.respond(async()=>({name:'cachedContents/other',displayName:'wrong',model:'models/'+model,expireTime:new Date(f.state.now+300000).toISOString(),usageMetadata:{totalTokenCount:2048}}));
  await assert.rejects(f.service.reconcile(endpoint,model,row.id),/身份/);
  assert.equal((await f.service.list())[0].bound,true,'核对失败不篡改上次事实');
});
