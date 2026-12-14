import assert from 'node:assert/strict';
import { createWorkspaceAdmission, workspaceAdmission } from '../src/api/workspaceAdmission.ts';
import { normalizeWorkspacePath, workspacesOverlap, evaluateParallelStart } from '../src/api/runScheduler.ts';

assert.equal(normalizeWorkspacePath('D:\\repo\\app\\..\\src\\'), 'd:/repo/src');
for (const [a,b] of [['D:/repo','d:\\repo\\src'],['D:/repo/src','D:/repo'],['/','/home/project'],['//server/share/repo','\\\\server\\share\\repo\\src'],['D:/repo','D:/repo/app/..']]) assert(workspacesOverlap(a,b));
assert(!workspacesOverlap('D:/repo','D:/repo-other'));
assert.equal(evaluateParallelStart([{key:'a',workspacePath:'D:/repo'}],{key:'b',workspacePath:'D:/repo/src'}).reason,'workspace-conflict');
const locks = createWorkspaceAdmission();
const root = locks.acquire('D:/repo',false);
assert.throws(()=>locks.acquire('D:/repo/src',false),/冲突/);
assert.throws(()=>locks.acquire('D:/repo/src',true),/冲突/);
assert.throws(()=>locks.acquire('D:/repo',false,root),/无效/);
assert.throws(()=>locks.acquire('D:/other',true,root),/无效/);
assert.throws(()=>locks.acquire('D:/repo',true,{release(){}}),/无效/);
const child1=locks.acquire('d:\\repo',true,root), child2=locks.acquire('D:/repo',true,root);
root.release(); root.release();
assert.throws(()=>locks.acquire('D:/repo',false),/冲突/,'父任务释放后尚未结束的子任务仍保护工作区');
assert.throws(()=>locks.acquire('D:/repo',true,root),/无效/);
child1.release(); child2.release();
const writer=locks.acquire('D:/repo',false);writer.release();
const reader1=locks.acquire('D:/repo',true), reader2=locks.acquire('D:/repo/src',true);
assert.throws(()=>locks.acquire('D:/repo',false),/冲突/);
reader1.release();reader2.release();
const unknown=locks.acquire(undefined,false);
assert.throws(()=>locks.acquire('D:/other',false),/冲突/);unknown.release();
assert.throws(()=>locks.acquire('relative/path',false),/绝对/);
assert.equal(locks.activeCount(),0);
const quarantined = createWorkspaceAdmission();
const uncertainWriter = quarantined.acquire('D:/unknown', false);
uncertainWriter.quarantine(); uncertainWriter.release();
assert.equal(quarantined.activeCount(), 1, '停止未确认不能释放准入与原生锁');
assert.throws(() => quarantined.acquire('D:/unknown/sub', false), /冲突/);
assert.throws(() => quarantined.acquire('D:/unknown', true, uncertainWriter), /未确认/);
quarantined.acquire('D:/independent', false).release();
console.log('PASS 同目录/父子目录/点段/UNC/根目录冲突，读共享，子任务租约身份与范围，幂等释放');

const storage=new Map();
globalThis.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)};
const invoke=async command=>{if(command==='verify_task_snapshot')throw Error('fixture snapshot mismatch');if(command==='path_exists')return {success:true,data:false};return command==='get_api_key'?'offline-test-key':null};
globalThis.window={__TAURI__:{core:{invoke}},__TAURI_INTERNALS__:{invoke},__CODEGHOST_TEST__:true};
(await import('../src/__tests__/persistent-kv-fixture.ts')).installPersistentKvFixture();
const {runAgent}=await import('../src/api/agent.ts');
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:()=>resolve()}};
const response=()=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'已检查'}}],usage:{prompt_tokens:7,completion_tokens:3}})+'\n\ndata: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
const base={providerId:'deepseek',model:'DeepSeek V3.2',apiKey:'offline-test-key',workspacePath:'D:/repo',maxIterations:2};
const started=deferred(),gate=deferred();let requests=0;
globalThis.fetch=async()=>{requests++;started.resolve();await gate.promise;return response()};
const first=runAgent('保持运行',base);await started.promise;
await assert.rejects(()=>runAgent('重叠写任务',{...base,workspacePath:'D:/repo/src'}),/冲突/);
await assert.rejects(()=>runAgent('无父租约只读任务',{...base,readOnlySubAgent:true}),/冲突/);
assert.equal(requests,1,'冲突必须在模型请求和任务Hook前拒绝');
const independent=runAgent('不同目录',{...base,workspacePath:'D:/other'});
gate.resolve();await Promise.all([first,independent]);assert.equal(workspaceAdmission.activeCount(),0);
console.log('PASS 生产入口阻止重叠任务，不同目录并行，正常结束释放');

globalThis.fetch=async()=>{throw Error('offline provider failure')};
await assert.rejects(()=>runAgent('失败任务',base), /offline provider failure/);assert.equal(workspaceAdmission.activeCount(),0);
// 失败场景可能触发供应商冷却；取消场景使用独立健康状态，避免被冷却提前拒绝。
const { resetProviderFailure } = await import('../src/api/providerConfig.ts');
resetProviderFailure(base.providerId);
const abort=new AbortController();abort.abort();
await assert.rejects(()=>runAgent('已取消',{...base,signal:abort.signal}),/abort/i);assert.equal(workspaceAdmission.activeCount(),0);
const liveAbort=new AbortController(), abortStarted=deferred();
globalThis.fetch=async(_url,init)=>{abortStarted.resolve();return new Promise((_resolve,reject)=>{init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true})})};
const cancelled=runAgent('运行中取消',{...base,signal:liveAbort.signal});await abortStarted.promise;liveAbort.abort();await assert.rejects(cancelled);assert.equal(workspaceAdmission.activeCount(),0);
globalThis.fetch=async()=>response();await runAgent('取消后可重新开始',base);assert.equal(workspaceAdmission.activeCount(),0);
console.log('PASS 供应商异常、预取消、运行中取消均释放，后续任务可重新准入');

const { inspectFailedTaskRetry } = await import('../src/api/sessionTasks.ts');
const snap={workspaceIdentity:'fixture-root',files:[{path:'a.txt',fingerprint:'sha256:'+'a'.repeat(64)}]};
const retryPlan={sessionId:'session',workspace:'D:/repo',runId:'run',planId:'plan',attemptId:'attempt',summary:'失败重试',status:'interrupted',safety:{baseline:snap,current:snap},attempts:[{attemptId:'attempt',runId:'run',status:'interrupted',stepIds:['step'],toolCalls:1}],steps:[{id:'step',text:'修复',s:'todo',failureReason:'检查失败',acceptance:'包含ok',paths:['a.txt'],checks:[{kind:'file_contains',path:'a.txt',text:'ok'}],evidenceRefs:[{status:'failed',attemptId:'attempt'}]}]};
assert.equal(inspectFailedTaskRetry(retryPlan,'session','D:/repo').allowed,true);
const held=workspaceAdmission.acquire('D:/repo',false);
await assert.rejects(()=>runAgent('重试',{...base,sessionId:'session',retryPlan}),/冲突/);
held.release();
await assert.rejects(()=>runAgent('快照校验失败',{...base,sessionId:'session',retryPlan}));
assert.equal(workspaceAdmission.activeCount(),0,'重试快照失败也必须释放准入');
console.log('PASS 受限重试与普通任务统一冲突，快照失败释放');

const native=new Map();
const overlap=(a,b)=>!a||!b||a===b||a.startsWith(b+'/')||b.startsWith(a+'/');
let nativeSeq=0;
const nativeInvoke=async(command,args={})=>{
  if(command==='workspace_lock_acquire'){
    const path=String(args.path||'');
    const readOnly=Boolean(args.readOnly);
    const parent=args.parentLeaseId?native.get(String(args.parentLeaseId)):undefined;
    if(args.parentLeaseId && (!parent || !readOnly || parent.path!==path)) throw Error('子任务工作区准入无效：父任务已结束、范围不匹配或请求写权限');
    for(const lease of native.values()){
      if(parent && (lease.id===parent.root || lease.root===parent.root)) continue;
      if(overlap(lease.path,path) && (!readOnly || !lease.readOnly)) throw Error('工作区已有冲突任务：相同或父子目录不能同时写入；请等待任务结束或使用隔离工作区');
    }
    const id=`native-${++nativeSeq}`;
    native.set(id,{id,path,readOnly,root:parent?.root||id});
    return id;
  }
  if(command==='workspace_lock_release'){ native.delete(String(args.leaseId||'')); return; }
  if(command==='verify_task_snapshot') throw Error('fixture snapshot mismatch');
  return command==='get_api_key'?'offline-test-key':null;
};
globalThis.window={__TAURI__:{core:{invoke:nativeInvoke}},__TAURI_INTERNALS__:{invoke:nativeInvoke},__CODEGHOST_TEST__:true,__CODEGHOST_NATIVE_WORKSPACE_LOCK__:true};
const {createWorkspaceAdmission:createNativeAdmission,flushNativeWorkspaceLock}=await import('../src/api/workspaceAdmission.ts');
const nativeGate=createNativeAdmission();
const otherGate=createNativeAdmission();
const nativeWriter=nativeGate.acquire('D:/repo',false);
await nativeWriter.bindNative();
assert.equal([...native.values()].filter(item=>item.path==='d:/repo').length,1);
await assert.rejects(otherGate.acquire('D:/repo/src',false).bindNative(),/冲突/,'另一上下文必须走跨进程锁拒绝重叠写入');
const nativeChild=nativeGate.acquire('D:/repo',true,nativeWriter);
await nativeChild.bindNative();
assert.equal(native.size,2,'只读子任务继承父级跨进程租约');
nativeWriter.release();
await flushNativeWorkspaceLock();
assert.equal(native.size,1,'父任务释放后子任务仍占用原生锁');
nativeChild.release();
await flushNativeWorkspaceLock();
assert.equal(native.size,0);
const isolated=nativeGate.acquire('D:/repo',false);
await isolated.bindNative();
isolated.release();
await flushNativeWorkspaceLock();
console.log('PASS 跨进程锁 mock：重叠写入拒绝，子任务继承，父释放后仍保护，结束清空');
