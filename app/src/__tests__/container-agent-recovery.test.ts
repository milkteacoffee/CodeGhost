import assert from 'node:assert/strict';
import {test} from 'node:test';
import {installPersistentKvFixture} from './persistent-kv-fixture';
import type {AgentOptions} from '../api/agentTypes';
import {projectTaskCompletion} from '../api/taskOutcome';

const workspace='D:/container-agent-fixture',storage=new Map<string,string>();
(globalThis as any).localStorage={getItem:(key:string)=>storage.get(key)??null,
  setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)};
const executions:any[]=[],queries:any[]=[],bodies:any[]=[];
let receiptState='exited',exitCode=0;
const invoke=async(command:string,args:any={})=>{
  if(command==='get_api_key')return 'synthetic-key';
  if(command==='workspace_code_version')return {fingerprint:'a'.repeat(64),files:1,capturedAt:1,scope:'non-ignored-workspace'};
  if(command==='path_exists')return {success:true,data:false};
  if(command==='checkpoint_capture'||command==='cancel_command')return null;
  if(command==='exec_command'){executions.push(args);return {success:false,sandboxed:true,outcome_unknown:true,stdout:'',stderr:'容器结果未知',exit_code:null};}
  if(command==='inspect_container_operation'){queries.push(args);return {operationId:args.operationId,state:receiptState,exitCode:receiptState==='exited'?exitCode:null};}
  throw new Error('Unexpected fixture command: '+command);
};
(globalThis as any).window={__TAURI__:{core:{invoke}},__TAURI_INTERNALS__:{invoke},__CODEGHOST_TEST__:true};
installPersistentKvFixture();
globalThis.fetch=async(_input,init)=>{
  bodies.push(JSON.parse(String(init?.body)));
  return new Response('data: '+JSON.stringify({choices:[{delta:{content:'原容器已核对；保持未完成验证与外部结果。'}}]})+'\n\ndata: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}});
};
const {executeTool}=await import('../api/tools');
const {operationJournal}=await import('../api/externalOperations');
const {runAgent}=await import('../api/agent');
const {createContinuationTracker}=await import('../api/continuationState');
const options:AgentOptions={providerId:'deepseek',model:'DeepSeek V3.2',mode:'fullauto',maxIterations:2,
  autoVerifyAfterEdits:false,workspacePath:workspace,permissionPolicy:{version:1,deny:[],ask:[],allow:[]}};
const call={name:'exec_command',arguments:{cmd:'/bin/sh',args:['-c','synthetic-private-command'],operationId:'model-forged-id',operation_id:'model-forged-id'}};

test('真实工具接线使用已落盘的宿主UUID，模型附加字段不能伪造关联',async()=>{
  executions.length=0;const sessionId='container-host-identity';
  const result=await executeTool(call,{workspacePath:workspace,sessionId});
  assert.equal(executions.length,1);assert.match(executions[0].operationId,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  assert.equal(executions[0].operationId,result.operationReceiptId);assert.notEqual(executions[0].operationId,call.arguments.operationId);
  const entry=(await operationJournal(sessionId,workspace)!.pending())[0];
  assert.equal(entry.containerProof?.operationId,result.operationReceiptId);
  assert.equal(entry.state,'unknown');assert.equal(result.outcomeUnknown,true);
});

test('Agent重启入口只读核对容器，退出0仍保留验证与停止债务',async()=>{
  const sessionId='container-agent-resume';const tracker=createContinuationTracker(sessionId,workspace);
  tracker.observe({name:'exec_command',arguments:{cmd:'node',args:['verify.mjs']}},{success:false,result:{exit_code:1},error:'verification failure'},true);
  const journal=operationJournal(sessionId,workspace)!;const id=await journal.begin(call);
  const stop={kind:'git_stop_unconfirmed' as const,operation:'exec_command',cleanup_timeout_ms:1,process_exited:false,stdout_eof:false,
    stderr_eof:false,close_received:false,stream_error:true,kill_error:'fixture'};
  tracker.observe(call,{success:false,outcomeUnknown:true,operationReceiptId:id,stopFailure:stop},false);
  tracker.pendingOperations(journal.key,[id]);const saved=tracker.snapshot();
  executions.length=0;queries.length=0;bodies.length=0;receiptState='exited';exitCode=0;
  const resumed=await runAgent('继续核对原容器',{...options,sessionId,continuationState:saved});
  assert.equal(queries.length,1);assert.equal(queries[0].operationId,id);assert.equal(executions.length,0);
  assert.deepEqual(await journal.pending(),[]);assert.equal(resumed.verification?.status,'failed');assert.equal(resumed.commandIncomplete,true);
  assert.deepEqual(resumed.continuationState?.commands,saved.commands);assert.notEqual(projectTaskCompletion(resumed,resumed.toolCalls).status,'done');
  const request=JSON.stringify(bodies.at(-1));assert.match(request,/宿主容器恢复回执/);assert.match(request,/输出可能丢失/);
  assert.match(request,/外部发布结果仍需独立证明/);
});

test('Agent找不到容器时保留未知，不重放命令或声称任务交付',async()=>{
  const sessionId='container-agent-missing',journal=operationJournal(sessionId,workspace)!;
  const id=await journal.begin(call);executions.length=0;queries.length=0;receiptState='unknown';
  const result=await runAgent('继续核对未知容器',{...options,sessionId});
  assert.equal(queries.length,1);assert.equal(executions.length,0);assert.equal((await journal.pending())[0].id,id);
  assert.notEqual(projectTaskCompletion(result,result.toolCalls).status,'done');
});
