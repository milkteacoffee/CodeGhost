import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { checkedSharedStorageSnapshot, SHARED_STORAGE_KEYS } from '../api/sharedStorageSnapshot';
import { ideConfigurationSyncRevision } from '../api/ideSync';

class FixtureStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
  clear() { this.values.clear(); }
}
const disk = new Map<string, string>();
const calls: Array<{command:string;key?:string}> = [];
const observed: string[] = [];
let rejectHistory = false;
let failHistory = false, failEntry = false, malformed = false;
let gate: Promise<void> | undefined, entered: (()=>void) | undefined;
const native = createPersistentKvFixture(async command => {
  if (command === 'plugin:event|listen' || command === 'plugin:event|unlisten') return 1;
  throw new Error('未授权的测试调用：'+command);
}, disk);
const invoke = async(command:string,args?:Record<string,unknown>)=>{
  calls.push({command,key:args?.key as string|undefined});
  if(command==='persistent_kv_get'&&args?.key==='codeghost.sessions'&&failHistory)throw new Error('独立历史读取失败');
  const result=await native(command,args);
  if(command==='persistent_kv_sync_snapshot'){
    if(malformed)return [];
    if(gate){const wait=gate;entered?.();await wait;}
    if(failEntry)return (result as Array<Record<string,unknown>>).map(item=>item.key==='codeghost.sessions'
      ?{key:item.key,changed:true,revision:'',error:'独立目录读取失败'}:item);
  }
  return result;
};
Object.assign(globalThis,{Storage:FixtureStorage,localStorage:new FixtureStorage(),window:{
  __TAURI_INTERNALS__:{invoke,transformCallback:()=>1},
  addEventListener:()=>{},dispatchEvent:(event:Event)=>{observed.push(event.type);if(rejectHistory&&event.type==='codeghost:history-rebased')(event as CustomEvent).detail.rejected=true;return true;},
}});
const kv=await import('../api/persistentKv');
const {rememberHistoryRevision}=await import('../api/historyRevision');
await kv.hydratePersistentKv();
const baseline=(label:string)=>JSON.stringify({work:[{id:'one',title:label,workspacePath:'D:/fixture/sync',status:'done',messages:[{t:'user',text:'保留正文'}]}]});
async function reset(label:string){
  failHistory=false;failEntry=false;malformed=false;rejectHistory=false;gate=undefined;entered=undefined;
  const values=[JSON.stringify({providers:{fixture:{enabled:true}}}),JSON.stringify({model:'base-'+label}),baseline(label)];
  for(const [index,key]of SHARED_STORAGE_KEYS.entries())await kv.compareExchangePersistentItem(key,disk.get(key)??null,values[index]);
  rememberHistoryRevision(JSON.parse(values[2]));await kv.syncExternalPersistentItems();calls.length=0;observed.length=0;
}

test('五轮未变化探测不展开历史，等长模型更新与偏好删除仍被接收',async()=>{
  await reset('unchanged');
  for(let index=0;index<5;index++)await kv.syncExternalPersistentItems();
  assert.equal(calls.filter(item=>item.command==='persistent_kv_sync_snapshot').length,5);
  assert.equal(calls.filter(item=>item.command==='persistent_kv_get').length,0);
  disk.set('codeghost.prefs.v1','{"model":"same-a"}');await kv.syncExternalPersistentItems();
  disk.set('codeghost.prefs.v1','{"model":"same-b"}');await kv.syncExternalPersistentItems();
  assert.equal(kv.persistentGetItem('codeghost.prefs.v1'),'{"model":"same-b"}');
  disk.delete('codeghost.prefs.v1');await kv.syncExternalPersistentItems();
  assert.equal(kv.persistentGetItem('codeghost.prefs.v1'),null);
  assert.ok(observed.includes('codeghost:external-model-preference'));
});

test('正文展开失败不阻断供应商与偏好，恢复后接收历史并清理本次同步告警',async()=>{
  await reset('history-error');
  disk.set('codeghost.sessions',baseline('另一端更新'));
  disk.set('codeghost.provider-config.v1','{"providers":{"new-provider":{"enabled":true}}}');
  disk.set('codeghost.prefs.v1','{"model":"model-during-error"}');failHistory=true;
  await kv.syncExternalPersistentItems();
  assert.match(kv.persistentGetItem('codeghost.provider-config.v1')!,/new-provider/);
  assert.match(kv.persistentGetItem('codeghost.prefs.v1')!,/model-during-error/);
  assert.match(kv.persistentGetItem('codeghost.sessions')!,/history-error/);
  assert.ok(kv.persistenceIssues().some(item=>item.key==='codeghost.sessions'));
  failHistory=false;await kv.syncExternalPersistentItems();
  assert.match(kv.persistentGetItem('codeghost.sessions')!,/另一端更新/);
  assert.ok(!kv.persistenceIssues().some(item=>item.key==='codeghost.sessions'));
});

test('单键目录读取失败与损坏偏好不拖累其他键，原内存记录保留',async()=>{
  await reset('entry-error');failEntry=true;
  disk.set('codeghost.prefs.v1','{"model":"still-applied"}');await kv.syncExternalPersistentItems();
  assert.match(kv.persistentGetItem('codeghost.prefs.v1')!,/still-applied/);
  assert.match(kv.persistentGetItem('codeghost.sessions')!,/entry-error/);
  failEntry=false;disk.set('codeghost.prefs.v1','{corrupt');disk.set('codeghost.sessions',baseline('history-still-applied'));
  await kv.syncExternalPersistentItems();
  assert.match(kv.persistentGetItem('codeghost.prefs.v1')!,/still-applied/);
  assert.match(kv.persistentGetItem('codeghost.sessions')!,/history-still-applied/);
});

test('探测回执在途时的本地未保存配置不被旧快照覆盖',async()=>{
  await reset('inflight');disk.set('codeghost.prefs.v1','{"model":"external-old"}');
  let release!:()=>void;let ready!:()=>void;
  gate=new Promise<void>(resolve=>{release=resolve;});const waiting=new Promise<void>(resolve=>{ready=resolve;});entered=ready;
  const sync=kv.syncExternalPersistentItems();await waiting;
  kv.persistentStorage.setItem('codeghost.prefs.v1','{"model":"local-unsaved"}');release();await sync;gate=undefined;
  await kv.flushPersistentKv();
  assert.equal(kv.persistentGetItem('codeghost.prefs.v1'),'{"model":"local-unsaved"}');
  assert.equal(disk.get('codeghost.prefs.v1'),'{"model":"local-unsaved"}');
});

test('整个历史文件缺失时保留当前记录，显式空列表可同步，拒绝的合并稍后重试',async()=>{
  await reset('missing');disk.delete('codeghost.sessions');await kv.syncExternalPersistentItems();
  assert.match(kv.persistentGetItem('codeghost.sessions')!,/missing/);
  disk.set('codeghost.sessions','{"work":[]}');await kv.syncExternalPersistentItems();
  assert.equal(kv.persistentGetItem('codeghost.sessions'),'{"work":[]}');
  disk.set('codeghost.sessions',baseline('保留运行中合并保护'));rejectHistory=true;await kv.syncExternalPersistentItems();
  assert.equal(kv.persistentGetItem('codeghost.sessions'),'{"work":[]}');
  rejectHistory=false;await kv.syncExternalPersistentItems();assert.match(kv.persistentGetItem('codeghost.sessions')!,/保留运行中合并保护/);
  malformed=true;await assert.rejects(kv.syncExternalPersistentItems,/回执格式/);
  malformed=false;await kv.syncExternalPersistentItems();
});

test('同步快照验证固定键、修订、完整性与延后历史，并恢复配置优先顺序',()=>{
  const frame=SHARED_STORAGE_KEYS.map(key=>({key,revision:'a'.repeat(64),changed:true,...(key!=='codeghost.sessions'?{value:'{}'}:{})}));
  assert.deepEqual(checkedSharedStorageSnapshot([...frame].reverse()).map(item=>item.key),SHARED_STORAGE_KEYS);
  const invalid:unknown[]=[undefined,{},[],[frame[0],frame[0],frame[2]],
    frame.map((item,index)=>index===0?null:item),
    frame.map((item,index)=>index===0?{...item,key:'codeghost.key.private'}:item),
    frame.map((item,index)=>index===0?{...item,revision:'invalid'}:item),
    frame.map((item,index)=>index===0?{...item,revision:1}:item),
    frame.map((item,index)=>index===0?{...item,changed:'true'}:item),
    frame.map((item,index)=>index===0?{...item,error:1}:item),
    frame.map((item,index)=>index===0?{...item,value:42}:item),
    frame.map((item,index)=>index===0?{...item,changed:false}:item),
    frame.map((item,index)=>index===0?{key:item.key,changed:true,revision:item.revision}:item),
    frame.map((item,index)=>index===0?{...item,error:'failure'}:item)];
  for(const value of invalid)assert.throws(()=>checkedSharedStorageSnapshot(value),/回执格式/);
  assert.equal(checkedSharedStorageSnapshot(frame.map((item,index)=>index===0?{key:item.key,changed:true,revision:'',error:'read-error'}:item))[0].error,'read-error');
});

test('读取故障恢复且磁盘内容未变化时清理本次同步告警，不重新展开历史',async()=>{
  await reset('same-revision-recovery');failEntry=true;
  await kv.syncExternalPersistentItems();
  assert.ok(kv.persistenceIssues().some(item=>item.key==='codeghost.sessions'));
  failEntry=false;calls.length=0;await kv.syncExternalPersistentItems();
  assert.ok(!kv.persistenceIssues().some(item=>item.key==='codeghost.sessions'));
  assert.equal(calls.filter(item=>item.command==='persistent_kv_get').length,0);
});

test('供应商密钥分组改名参与公开同步修订，密钥和请求头仍不参与',()=>{
  const value={providers:{'oneapi-group':{parentProviderId:'oneapi',groupName:'分组一',headers:{secret:'dummy-only'}}}};
  const first=ideConfigurationSyncRevision(JSON.stringify(value),'{}');
  value.providers['oneapi-group'].groupName='分组二';
  const renamed=ideConfigurationSyncRevision(JSON.stringify(value),'{}');assert.notEqual(renamed,first);
  value.providers['oneapi-group'].headers.secret='different-dummy-only';
  assert.equal(ideConfigurationSyncRevision(JSON.stringify(value),'{}'),renamed);
});
