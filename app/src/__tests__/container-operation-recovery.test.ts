import assert from 'node:assert/strict';
import {test} from 'node:test';
import {containerOperationProof,inspectContainerOperation,validContainerProof} from '../api/containerOperationRecovery';
import {ExternalOperationJournal} from '../api/externalOperations';
import {shellCall,shellServer,shellWorkspace} from './shell-recovery-fixture';
import {prepareShellOperation} from '../api/shellOperationRecovery';

const workspace='D:/container-fixture';
const operationId='b1e8d5d4-1163-4201-b815-72a0b668c881';
const call={name:'exec_command',arguments:{cmd:'/bin/sh',args:['-c','private-body-must-not-persist']}};
function fixture(){
  const disk=new Map<string,string>();
  const store={async read(key:string){return disk.get(key)??null;},async exchange(key:string,before:string|null,after:string){
    if((disk.get(key)??null)!==before)return {swapped:false};disk.set(key,after);return {swapped:true};
  }};
  return {disk,store,journal:new ExternalOperationJournal('container-session',workspace,store)};
}

test('恢复证明绑定宿主UUID和工作区，拒绝错误身份且不调用原生',async()=>{
  const proof=containerOperationProof(operationId,workspace);let calls=0;
  const inspect=async()=>{calls++;return {operationId,state:'exited',exitCode:0};};
  assert(validContainerProof(proof));
  for(const id of ['', 'x'.repeat(36),operationId.toUpperCase()])assert.throws(()=>containerOperationProof(id,workspace));
  assert.equal(await inspectContainerOperation(proof,'D:/other',undefined,inspect),'unknown');
  assert.equal(await inspectContainerOperation({...proof,workspaceDigest:'bad'},workspace,undefined,inspect),'unknown');
  assert.equal(calls,0);
  assert.equal(await inspectContainerOperation(proof,'d:\\CONTAINER-fixture\\',undefined,inspect),'confirmed');
  assert.equal(calls,1);
});

test('退出码只接受同一身份的有符号32位整数，未知和未启动不制造成功',async()=>{
  const proof=containerOperationProof(operationId,workspace);
  for(const exitCode of [0,1,-1,2147483647,-2147483648])assert.equal(
    await inspectContainerOperation(proof,workspace,undefined,async args=>{
      assert.deepEqual(args,{workspacePath:workspace,operationId});return {operationId,state:'exited',exitCode};
    }),exitCode===0?'confirmed':'failed');
  for(const value of [null,[],{}, {operationId:crypto.randomUUID(),state:'exited',exitCode:0},
    ...[null,undefined,'0',false,1.5,2147483648,-2147483649].map(exitCode=>({operationId,state:'exited',exitCode})),
    {operationId,state:'running',exitCode:0},{operationId,state:'unknown',exitCode:0},{operationId,state:'not-started',exitCode:0}]){
    assert.equal(await inspectContainerOperation(proof,workspace,undefined,async()=>value),'unknown');
  }
  assert.equal(await inspectContainerOperation(proof,workspace,undefined,async()=>({operationId,state:'not-started',exitCode:null})),'not-started');
  assert.equal(await inspectContainerOperation(proof,workspace,undefined,async()=>{throw new Error('engine offline');}),'unknown');
});

test('取消立即返回，迟到的只读回执不替代取消',async()=>{
  const proof=containerOperationProof(operationId,workspace),stop=new AbortController();
  let finish!:(value:unknown)=>void;
  const pending=inspectContainerOperation(proof,workspace,stop.signal,()=>new Promise(resolve=>{finish=resolve;}));
  stop.abort(new DOMException('fixture stop','AbortError'));
  await assert.rejects(pending,/fixture stop/);finish({operationId,state:'exited',exitCode:0});
  let called=false;await assert.rejects(inspectContainerOperation(proof,workspace,stop.signal,async()=>{called=true;}));assert.equal(called,false);
});

test('重建日志只终结准确本次容器集合，不存命令正文、不清其他未知回执',async()=>{
  for(const state of ['confirmed','failed','not-started'] as const){
    const {journal,disk,store}=fixture();const id=await journal.begin(call);
    await journal.settle(id,call,{success:false,outcomeUnknown:true});
    const mcp=await journal.begin({name:'mcp_call_tool',arguments:{server_id:'synthetic',tool_name:'publish'}});
    const restarted=new ExternalOperationJournal('container-session',workspace,store);
    await assert.rejects(restarted.begin(call),/OPERATION_OUTCOME_UNKNOWN/);
    await restarted.reconcile(async()=>{throw new Error('unexpected git query');},{inspectContainer:async proof=>{
      assert.equal(proof.operationId,id);return state;
    }});
    assert.deepEqual((await restarted.pending()).map(entry=>entry.id),[mcp]);
    assert.deepEqual(await restarted.settledContainerOperations([id]),[{id,state}]);
    assert.deepEqual(await restarted.settledContainerOperations([]),[]);
    assert(![...disk.values()].join('').includes('private-body-must-not-persist'));
    assert.deepEqual(await restarted.confirmedMcpFailures(),[]);
  }
});

test('普通本地Shell找不到原生容器记录时仍未知，显式Shell适配器不被替代',async()=>{
  const {journal}=fixture();const id=await journal.begin(call);
  await journal.reconcile(async()=>false,{inspectContainer:async()=> 'unknown'});
  assert.deepEqual((await journal.pending()).map(entry=>entry.id),[id]);
  const other=fixture();const shellJournal=new ExternalOperationJournal('shell',shellWorkspace,other.store);
  const plan=prepareShellOperation(shellCall,shellWorkspace,[shellServer()])!;
  await shellJournal.begin(shellCall,undefined,undefined,plan.proof);
  let containerQueries=0,shellQueries=0;
  await shellJournal.reconcile(async()=>false,{inspectContainer:async()=>{containerQueries++;return 'confirmed';},
    inspectShell:async()=>{shellQueries++;return false;}});
  assert.equal(containerQueries,0);assert.equal(shellQueries,1);assert.equal((await shellJournal.pending()).length,1);
});

test('恢复期间身份或序号漂移与过期回执不能确认原操作',async()=>{
  for(const field of ['signature','startedRevision']){
    const {journal,disk}=fixture();await journal.begin(call);
    await journal.reconcile(async()=>false,{inspectContainer:async()=>{
      const value=JSON.parse(disk.get(journal.key)!);value.revision++;
      value.entries[0][field]=field==='signature'?'f'.repeat(64):value.revision;
      disk.set(journal.key,JSON.stringify(value));return 'confirmed';
    }});
    assert.equal((await journal.pending()).length,1);
  }
  const {journal}=fixture();await journal.begin(call);
  await journal.reconcile(async()=>false,{maximumMs:1,inspectContainer:async()=>{
    await new Promise(resolve=>setTimeout(resolve,10));return 'confirmed';
  }});
  assert.equal((await journal.pending()).length,1);
});
