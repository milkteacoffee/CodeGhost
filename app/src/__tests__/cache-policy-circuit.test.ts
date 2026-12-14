import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {createPersistentKvFixture} from './persistent-kv-fixture';
const disk=new Map<string,string>(),legacy=new Map<string,string>();
Object.assign(globalThis,{localStorage:{getItem:(key:string)=>legacy.get(key)??null,setItem:(key:string,value:string)=>legacy.set(key,value),removeItem:(key:string)=>legacy.delete(key)},
  window:{__CODEGHOST_TEST__:true,__TAURI_INTERNALS__:{invoke:createPersistentKvFixture(async()=>null,disk)}}});
const circuit=await import('../api/cachePolicyCircuit');
const {restoreCachePolicyAudit}=await import('../api/modelCachePolicy');
const {CACHE_POLICY_CIRCUIT_KEY:key,parseCachePolicyCircuit:parse,appendCachePolicyPause:pause,pausedCachePolicyCircuit:paused}=circuit;
const empty=()=>parse(null),namespace='12345678-1234-4234-9234-123456789abc';
const id=(n:number)=>namespace+':'+n.toString(16).padStart(64,'0');
const policy=(n:number)=>({enabled:true,namespace,routeBinding:n.toString(16).padStart(64,'0')});
test('暂停记录严格解析，损坏、重复、非法UUID及容量越界均拒绝',()=>{
  assert.deepEqual(empty(),{revision:1,entries:[]});
  const entry={id:id(1),until:100,failures:1};
  for(const raw of ['', '{}', 'x'.repeat(65537),JSON.stringify({revision:1,entries:[entry,entry]}),
    JSON.stringify({revision:1,entries:[{...entry,id:'-'.repeat(36)+':'+ 'a'.repeat(64)}]}),
    JSON.stringify({revision:1,entries:Array.from({length:129},(_,n)=>({...entry,id:id(n)}))}),
    JSON.stringify({revision:1,entries:[{...entry,failures:0}]}),JSON.stringify({revision:1,entries:[],globalUntil:-1})])assert.throws(()=>parse(raw));
});
test('范围相互隔离、24小时到期，过期条目可回收',()=>{
  const state=pause(empty(),id(1),1000);
  assert.equal(paused(state,id(1),1001),true);assert.equal(paused(state,id(2),1001),false);
  assert.equal(paused(state,id(1),1000+86400000),false);
  const recovered=pause(state,id(2),1000+86400000);assert.equal(recovered.entries.length,1);
  assert.equal(state.entries[0].failures,1);
});
test('重复拒绝计数有界；饱和只暂停附加字段，不丢弃已有范围',()=>{
  let state=empty();for(let n=0;n<128;n++)state=pause(state,id(n),1000);
  const saturated=pause(state,id(129),1001);assert.equal(saturated.entries.length,128);
  assert.equal(paused(saturated,id(130),1002),true);assert.equal(paused(saturated,id(130),1001+86400000),false);
  assert.equal(pause(state,id(1),1002).entries[1].failures,2);
});
test('只归因本次添加的参数和400/422；不凭消息文字或模糊路径停用',()=>{
  const audit={revision:1 as const,state:'applied' as const,parameters:['prompt_cache_options','system.1.cache_control']};
  for(const status of [400,422])for(const param of ['prompt_cache_options','prompt_cache_options.ttl','system[1].cache_control.ttl','system.1.cache_control'])assert.equal(circuit.isCachePolicyParameterFailure(audit,status,param),true);
  for(const status of [401,403,429,500])assert.equal(circuit.isCachePolicyParameterFailure(audit,status,'prompt_cache_options'),false);
  for(const param of [undefined,'invalid cache option','prompt_cache_key','system[0].cache_control','messages[1].content[0].cache_control','prompt_cache_options_evil','https://secret.example/?key=x'])assert.equal(circuit.isCachePolicyParameterFailure(audit,400,param),false);
  assert.equal(circuit.isCachePolicyParameterFailure({...audit,state:'default'},400,'prompt_cache_options'),false);
});
test('审计仅恢复白名单参数，不恢复正文或凭据',()=>{
  const input={revision:1,state:'applied',parameters:['system.1.cache_control'],circuitStatus:'stored',secret:'synthetic-secret'};
  const audit=restoreCachePolicyAudit(input);assert.ok(audit);assert.equal('secret' in audit,false);
  assert.equal(restoreCachePolicyAudit({...input,parameters:['system.secret']}),undefined);
  assert.equal(restoreCachePolicyAudit({...input,circuitStatus:'unknown'}),undefined);
});
test('原生KV暂停写入可持久恢复；新配置周期不继承旧暂停',async()=>{
  assert.equal(await circuit.readCachePolicyCircuit(policy(500)),'closed');
  assert.equal(await circuit.suspendCachePolicyCircuit(id(500)),'stored');
  const raw=disk.get(key);assert.ok(raw);assert.equal(paused(parse(raw),id(500)),true);
  assert.equal(await circuit.readCachePolicyCircuit(policy(500)),'open');
  assert.equal(await circuit.readCachePolicyCircuit(policy(501)),'closed');
  assert.doesNotMatch(raw,/synthetic-secret|endpoint|apiKey|messages|instructions/);
});
test('仅磁盘上存在的暂停会在新读取时生效，损坏状态保留且拒绝注入',async()=>{
  disk.set(key,JSON.stringify(pause(empty(),id(600))));
  assert.equal(await circuit.readCachePolicyCircuit(policy(600)),'open');
  disk.set(key,'corrupted');assert.equal(await circuit.readCachePolicyCircuit(policy(601)),'unavailable');
  assert.equal(disk.get(key),'corrupted');disk.delete(key);
});
test('本进程暂停也遵守24小时时限',async()=>{
  assert.equal(await circuit.readCachePolicyCircuit(policy(701)),'closed');
  const original=Date.now,start=original();
  try{Date.now=()=>start;assert.equal(await circuit.suspendCachePolicyCircuit(id(700)),'stored');
    Date.now=()=>start+86400001;assert.equal(await circuit.readCachePolicyCircuit(policy(700)),'closed');
  }finally{Date.now=original;}
});
test('独立新进程只凭持久记录恢复暂停，不依赖旧模块内存',()=>{
  const raw=JSON.stringify(pause(empty(),id(800)));
  const code=`const rows=new Map([[${JSON.stringify(key)},${JSON.stringify(raw)}]]);
    globalThis.localStorage={getItem:key=>rows.get(key)??null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};
    const {readCachePolicyCircuit}=await import('./src/api/cachePolicyCircuit.ts');
    process.stdout.write(await readCachePolicyCircuit(${JSON.stringify(policy(800))}));`;
  const result=spawnSync(process.execPath,['--import','tsx','--input-type=module','--eval',code],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'open');
});
test('暂停状态读取超时有界，未拿到状态时禁止附加字段',async()=>{
  const host=window.__TAURI_INTERNALS__!,original=host.invoke;let release!:(value:null)=>void;
  host.invoke=((command:string,args?:Record<string,unknown>)=>command==='persistent_kv_get'&&args?.key===key?new Promise<null>(resolve=>{release=resolve;}):original(command,args)) as typeof original;
  try{assert.equal(await circuit.readCachePolicyCircuit(policy(900)),'unavailable');}
  finally{host.invoke=original;release?.(null);}
});
