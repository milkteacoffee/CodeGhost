import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
const disk = new Map<string,string>();
let failCompare = false;
let failDelete = false;
const deletedKeys: string[] = [];
const fixture = createPersistentKvFixture(async command => command === 'list_configured_providers' ? [] : null, disk);
const invoke = async (command: string, args?: Record<string,unknown>) => {
  if (command === 'delete_api_key') {
    if (failDelete) throw new Error('合成凭据删除失败');
    deletedKeys.push(String(args?.providerId)); return;
  }
  if (failCompare && (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded')) {
    failCompare = false; return { swapped:false,currentValue:disk.get(String(args?.key)) ?? null };
  }
  return fixture(command,args);
};
Object.assign(globalThis,{window:{__TAURI_INTERNALS__:{invoke},__CODEGHOST_TEST__:true,dispatchEvent:()=>true}});
const {hydratePersistentKv,persistentStorage,flushPersistentKv,readPersistentItem}=await import('../api/persistentKv');
await hydratePersistentKv();
const {ideConfiguration}=await import('../api/ideConfiguration');
const {ideManagement}=await import('../api/ideManagement');
const {getAgentSettings,saveAgentSettings,newMcpServer}=await import('../api/agentSettings');
const {getProviderOverride}=await import('../api/providerConfig');

test('创建渠道实际写入共享配置、名称和最近项目投影，不包含凭据',async()=>{
  persistentStorage.setItem('codeghost.prefs.v1',JSON.stringify({recentWorkspacePaths:['D:/Demo','d:\\demo','D:/Second'],privateFixture:'do-not-project'}));
  await flushPersistentKv();
  let before=await ideConfiguration();
  const created=await ideConfiguration({action:'createProvider',revision:before.revision,name:'合成中转站'});
  const provider=created.providers.find(row=>row.name==='合成中转站')!;
  assert.ok(provider);assert.match(provider.id,/^oneapi-/);assert.equal(provider.models.length,0);
  assert.deepEqual(created.recentWorkspacePaths,['D:/Demo','D:/Second']);assert.equal(created.networkRequests,0);
  assert.doesNotMatch(JSON.stringify(created),/do-not-project/);
  const saved=await ideConfiguration({action:'saveProvider',providerId:provider.id,revision:created.revision,name:'已重命名渠道',enabled:true,
    baseUrl:'https://fixture.invalid/v1',protocol:'openai',models:['fixture-model']});
  assert.equal(saved.providers.find(row=>row.id===provider.id)?.name,'已重命名渠道');
  assert.equal(getProviderOverride(provider.id).displayName,'已重命名渠道');
  before=await ideConfiguration();
  await assert.rejects(ideConfiguration({action:'createProvider',revision:'old'}),/变化/);
  assert.equal((await ideConfiguration()).providers.length,before.providers.length);
  await assert.rejects(ideConfiguration({action:'createProvider',revision:before.revision,name:'bad\nname'}),/名称/);
  await assert.rejects(ideConfiguration({action:'createProvider',revision:before.revision,name:'长'.repeat(81)}),/名称/);
  failCompare=true;
  await assert.rejects(ideConfiguration({action:'createProvider',revision:before.revision}),/另一端/);
  assert.equal((await ideConfiguration()).providers.length,before.providers.length);
  await assert.rejects(ideConfiguration({action:'saveProvider',providerId:provider.id,revision:before.revision,name:'',enabled:true,models:[],protocol:'openai'}),/名称/);
});

test('常规设置保存保留MCP秘密和未知字段，并发、非法字段、非法风格拒绝覆盖',async()=>{
  saveAgentSettings({...getAgentSettings(),autoVerifyAfterEdits:true,outputStyleId:'default',
    mcpServers:[{...newMcpServer(),name:'合成连接',env:'AUTH_TOKEN=private-fixture-secret'}]});
  await flushPersistentKv();
  const before=await ideManagement('D:/fixture',{action:'general'});
  assert.equal(before.autoVerifyAfterEdits,true);assert.doesNotMatch(JSON.stringify(before),/private-fixture-secret|mcpServers|prompt/);
  const saved=await ideManagement('D:/fixture',{action:'saveGeneral',revision:String(before.revision),patch:{autoVerifyAfterEdits:false,outputStyleId:'concise'}});
  assert.equal(saved.autoVerifyAfterEdits,false);assert.equal(saved.outputStyleId,'concise');
  assert.match(String(await readPersistentItem('codeghost.agent-settings.v1')),/private-fixture-secret/);
  await assert.rejects(ideManagement('D:/fixture',{action:'saveGeneral',revision:String(before.revision),patch:{autoVerifyAfterEdits:true}}),/另一端/);
  for(const patch of [{autoVerifyAfterEdits:'yes'},{outputStyleId:'unknown'},{mcpServers:[]}]) {
    await assert.rejects(ideManagement('D:/fixture',{action:'saveGeneral',revision:String(saved.revision),patch}),/无效|不存在/);
  }
  failCompare=true;
  await assert.rejects(ideManagement('D:/fixture',{action:'saveGeneral',revision:String(saved.revision),patch:{autoVerifyAfterEdits:true}}),/变化/);
  assert.equal((await ideManagement('D:/fixture',{action:'general'})).autoVerifyAfterEdits,false);
});

test('IDE输出预算正确保存和清除，拒绝错误及越界值，保留其他模型与隐藏能力', async () => {
  const created = await ideConfiguration({ action: 'createProvider', revision: (await ideConfiguration()).revision, name: '预算合成站' });
  const provider = created.providers.find(item => item.name === '预算合成站')!;
  const base = { action: 'saveProvider' as const, providerId: provider.id, enabled: true,
    baseUrl: 'https://fixture.invalid/v1', protocol: 'openai' as const, models: ['budget-model', 'other'] };
  const saved = await ideConfiguration({ ...base, revision: created.revision,
    capabilities: { 'budget-model': { contextTokens: 128000, maxOutputTokens: 8000, tools: true }, other: { vision: true } } });
  assert.equal(saved.providers.find(item => item.id === provider.id)?.models[0].maxOutputTokens, 8000);
  for (const maxOutputTokens of [0, -1, 1.1, 1000000000, 128001]) {
    await assert.rejects(ideConfiguration({ ...base, revision: saved.revision,
      capabilities: { 'budget-model': { contextTokens: 128000, maxOutputTokens } } }), /能力格式/);
  }
  assert.equal(getProviderOverride(provider.id).modelCapabilities?.['budget-model'].maxOutputTokens, 8000);
  const legacy = await ideConfiguration({ ...base, revision: saved.revision, replaceVisibleCapabilities: true,
    capabilities: { 'budget-model': { contextTokens: 128000 }, other: { vision: true } } });
  assert.equal(getProviderOverride(provider.id).modelCapabilities?.['budget-model'].maxOutputTokens, 8000, '旧插件只替换其可见字段');
  const cleared = await ideConfiguration({ ...base, revision: legacy.revision, replaceVisibleCapabilities: true, replaceOutputBudget: true,
    capabilities: { 'budget-model': { contextTokens: 128000 }, other: { vision: true } } });
  assert.equal(getProviderOverride(provider.id).modelCapabilities?.['budget-model'].maxOutputTokens, undefined);
  assert.equal(cleared.providers.find(item => item.id === provider.id)?.models[1].vision, true);
});

test('IDE删除仅接受当前自定义配置，取消在UI处理，旧修订和凭据失败不移除配置', async () => {
  const before = await ideConfiguration();
  await assert.rejects(ideConfiguration({ action: 'deleteProvider', providerId: 'openai', revision: before.revision }), /只能删除/);
  const created = await ideConfiguration({ action: 'createProvider', revision: before.revision, name: '删除合成站' });
  const provider = created.providers.find(item => item.name === '删除合成站')!;
  const deletionCount = deletedKeys.length;
  const preflight = await ideConfiguration({ action: 'prepareDeleteProvider', providerId: provider.id, revision: created.revision });
  assert.equal(preflight.providerDeletion?.providerId, provider.id);
  assert.equal(deletedKeys.length, deletionCount, '准备删除只做修订和分组检查');
  assert.equal(preflight.providers.some(item => item.id === provider.id), true);
  await assert.rejects(ideConfiguration({ action: 'deleteProvider', providerId: provider.id, revision: 'stale' }), /变化/);
  failDelete = true;
  await assert.rejects(ideConfiguration({ action: 'deleteProvider', providerId: provider.id, revision: created.revision }), /凭据/);
  assert.equal((await ideConfiguration()).providers.some(item => item.id === provider.id), true);
  failDelete = false;
  const removed = await ideConfiguration({ action: 'deleteProvider', providerId: provider.id, revision: created.revision });
  assert.equal(removed.providers.some(item => item.id === provider.id), false);
  assert.ok(deletedKeys.includes(provider.id));
  const another = await ideConfiguration({ action: 'createProvider', revision: removed.revision, name: '原生删除合成站' });
  const native = another.providers.find(item => item.name === '原生删除合成站')!;
  failDelete = true;
  const nativeRemoved = await ideConfiguration({ action: 'deleteProvider', providerId: native.id, revision: another.revision,
    credentialAlreadyRemoved: false }, true);
  assert.equal(nativeRemoved.providers.some(item => item.id === native.id), false, '原生成功删除回执不依赖JS凭据写能力');
  failDelete = false;
});
