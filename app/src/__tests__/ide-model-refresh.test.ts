import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPersistentKvFixture} from './persistent-kv-fixture';
const disk=new Map<string,string>();let mode='ok';let calls=0;
const invoke=createPersistentKvFixture(async(command,args)=>{
  if(command==='list_configured_providers')return [{id:'deepseek',has_key:true}];
  if(command==='get_api_key')return mode==='noKey'?'':'independent-catalog-fixture';
  if(command==='discover_model_catalog'){
    calls++;assert.equal(args?.apiKey,mode==='noKey'?'':'independent-catalog-fixture');
    if(mode==='fail')throw new Error('合成目录暂不可用');if(mode==='empty')return [];
    if(mode==='stale')saveProviderOverride('deepseek',{models:['external-change']});
    if(mode==='external'){
      const raw=JSON.parse(disk.get('codeghost.provider-config.v1')!);
      raw.providers.deepseek.models=['external-host-model'];raw.externalMetadata='preserved';
      disk.set('codeghost.provider-config.v1',JSON.stringify(raw));
    }
    return [{id:'new-model',capabilities:{contextTokens:32000,tools:true}}];
  }
  throw new Error('未授权调用：'+command);
},disk);
Object.assign(globalThis,{window:{__TAURI_INTERNALS__:{invoke},__CODEGHOST_TEST__:true,dispatchEvent:()=>true}});
const {hydratePersistentKv,flushPersistentKv,persistentStorage}=await import('../api/persistentKv');await hydratePersistentKv();
const {saveProviderOverride,getProviderOverride}=await import('../api/providerConfig');
const {ideConfiguration}=await import('../api/ideConfiguration');
const {inspectIdeSync}=await import('../api/ideSync');
test('供应商本地刷新不联网，目录显式刷新合并模型且保留旧能力与偏好',async()=>{
  saveProviderOverride('deepseek',{enabled:true,baseUrl:'https://fixture.invalid/v1',models:['kept'],modelCapabilities:{kept:{contextTokens:128000}}});
  persistentStorage.setItem('codeghost.prefs.v1',JSON.stringify({providerId:'deepseek',model:'kept'}));await flushPersistentKv();
  const before=await ideConfiguration();assert.equal(calls,0);
  const refreshed=await ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:before.revision});await flushPersistentKv();
  assert.equal(calls,1);assert.equal(refreshed.networkRequests,1);assert.deepEqual(getProviderOverride('deepseek').models,['kept','new-model']);
  assert.equal(getProviderOverride('deepseek').modelCapabilities?.kept.contextTokens,128000);assert.equal(refreshed.current.model,'kept');
  const sync=await inspectIdeSync('D:/fixture','',async key=>disk.get(key)??null);assert.equal(sync.configurationRevision,refreshed.syncRevision);
  assert.ok(!JSON.stringify(refreshed).includes('independent-catalog-fixture'));
});
test('目录空响应或失败不清空配置，过期修订不发请求',async()=>{
  for(const failure of ['empty','fail']){mode=failure;const before=await ideConfiguration();const models=getProviderOverride('deepseek').models;
    await assert.rejects(ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:before.revision}));assert.deepEqual(getProviderOverride('deepseek').models,models);}
  const beforeCalls=calls;await assert.rejects(ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:'old'}),/变化/);assert.equal(calls,beforeCalls);
});
test('在途目录结果不能覆盖另一端的新配置',async()=>{
  mode='stale';const before=await ideConfiguration();await assert.rejects(ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:before.revision}),/变化/);
  assert.deepEqual(getProviderOverride('deepseek').models,['external-change']);
});
test('停用供应商和缺少凭据时不能发送目录请求',async()=>{
  mode='ok';saveProviderOverride('deepseek',{enabled:false});
  let before=await ideConfiguration();const count=calls;
  await assert.rejects(ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:before.revision}),/停用/);
  mode='noKey';saveProviderOverride('deepseek',{enabled:true,baseUrl:'https://fixture.invalid/v1'});
  before=await ideConfiguration();
  await assert.rejects(ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:before.revision}),/密钥/);
  assert.equal(calls,count);
});
test('本地服务手动刷新目录不要求云密钥，且保留已有模型',async()=>{
  mode='noKey';saveProviderOverride('vllm',{enabled:true,baseUrl:'http://127.0.0.1:8000/v1',protocol:'openai',models:['local-kept']});
  const before=await ideConfiguration();
  const result=await ideConfiguration({action:'refreshModels',providerId:'vllm',revision:before.revision});
  assert.equal(result.networkRequests,1);
  assert.deepEqual(getProviderOverride('vllm').models,['local-kept','new-model']);
});
test('另一进程在目录请求期间修改磁盘时拒绝迟到结果，随后可重新刷新',async()=>{
  mode='ok';saveProviderOverride('deepseek',{enabled:true,models:['original-model'],baseUrl:'https://fixture.invalid/v1'});await flushPersistentKv();
  let before=await ideConfiguration();mode='external';
  await assert.rejects(ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:before.revision}),/另一端/);
  const saved=JSON.parse(disk.get('codeghost.provider-config.v1')!);
  assert.deepEqual(saved.providers.deepseek.models,['external-host-model']);assert.equal(saved.externalMetadata,'preserved');
  mode='ok';before=await ideConfiguration();
  await ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:before.revision});await flushPersistentKv();
  assert.deepEqual(getProviderOverride('deepseek').models,['external-host-model','new-model']);
});
test('请求前的磁盘变化和不适用的本地发现操作均在联网前拒绝',async()=>{
  mode='ok';const before=await ideConfiguration(),count=calls;
  const raw=JSON.parse(disk.get('codeghost.provider-config.v1')!);
  raw.providers.deepseek.models=['changed-before-request'];disk.set('codeghost.provider-config.v1',JSON.stringify(raw));
  await assert.rejects(ideConfiguration({action:'refreshModels',providerId:'deepseek',revision:before.revision}),/未发送/);
  const latest=await ideConfiguration();
  await assert.rejects(ideConfiguration({action:'discoverLocalModels',providerId:'deepseek',revision:latest.revision}),/只能读取本地/);
  await assert.rejects(ideConfiguration({action:'discoverLocalModels',providerId:'vllm',revision:latest.revision}),/回环/);
  assert.equal(calls,count);assert.deepEqual(getProviderOverride('deepseek').models,['changed-before-request']);
});
