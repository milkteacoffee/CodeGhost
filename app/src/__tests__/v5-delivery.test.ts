import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emptyHandoff,handoffMarkdown,parseHandoff,handoffSkill,compareHandoffFiles } from '../api/handoff';
import { verificationVersionStatus } from '../api/workspaceVersion';
import { fileVerificationStatus } from '../api/verificationScope';
import { appendUsage,parseUsageLedger } from '../api/usageLedger';
import { rawProviderTokens } from '../api/requestAudit';
import { settleMcpTask } from '../api/mcpTasks';
import { modelDataDestination,setLocalModelsOnly } from '../api/dataFlow';
import { providerFetch } from '../api/chat';
import { reducer, initialState } from '../store/store';

const storage=new Map<string,string>();
Object.assign(globalThis,{window:Object.assign(new EventTarget(),{__CODEGHOST_TEST__:true}),localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)}});

test('本机策略在fetch前阻断远程模型，回环可执行且不误认自建远程为本机',async()=>{
  assert.equal(modelDataDestination('https://private.example/v1').kind,'remote');
  assert.equal(modelDataDestination('http://127.0.0.1.evil.example/v1').kind,'remote');
  assert.equal(modelDataDestination('http://[::1]:11434/v1').kind,'loopback');
  const fetch=globalThis.fetch;let sent=0;
  globalThis.fetch=async()=>{sent++;return new Response('{}');};
  try{setLocalModelsOnly(true);assert.throws(()=>providerFetch('https://remote.invalid/v1',{method:'POST'}),/LOCAL_MODEL_ONLY/);assert.equal(sent,0);
    await providerFetch('http://localhost:11434/v1',{method:'POST'});assert.equal(sent,1);
  }finally{setLocalModelsOnly(false);globalThis.fetch=fetch;}
});

const version={fingerprint:'a'.repeat(64),files:2,scope:'non-ignored-workspace' as const,capturedAt:1,runtimeId:'b'.repeat(64),environmentFingerprint:'c'.repeat(64),mutationRevision:'d'.repeat(64)};
test('代码、进程重启、工具链与依赖活动任一变化均使旧通过失效',()=>{
  assert.equal(verificationVersionStatus(version,{...version}),'valid');
  for(const key of ['fingerprint','runtimeId','environmentFingerprint','mutationRevision'] as const)assert.equal(verificationVersionStatus(version,{...version,[key]:'f'.repeat(64)}),'stale');
  const record={status:'passed' as const,exitCode:0,codeVersion:version,evidenceScope:{runId:'run-1',paths:['src/a.ts'],basis:'approved-plan' as const,recordedAt:new Date().toISOString()}};
  assert.equal(fileVerificationStatus('src/a.ts',record,version),'valid');assert.equal(fileVerificationStatus('src/b.ts',record,version),'unknown');
  assert.equal(fileVerificationStatus('src/a.ts',record,{...version,runtimeId:'f'.repeat(64)}),'stale');
});

test('请求回执贯通所选与实际路由，原始缓存Token单列，重复回调不双计',()=>{
  const now=Date.now(),day=new Date(now).toISOString().slice(0,10);
  const event={requestId:'request-1',requestDay:day,providerId:'actual',model:'small',probe:false,outcome:'failure' as const,durationMs:4,retryAttempt:1,
    usage:{inputTokens:10,outputTokens:2,cacheReadTokens:8},budgetPricing:{inputPerMillion:2,outputPerMillion:4},
    audit:{taskId:'task',attemptId:'attempt',selectedProviderId:'chosen',selectedModel:'large',providerId:'actual',model:'small',routeReason:'provider-fallback' as const,
      outcome:'failure' as const,retryAttempt:1,reportedModel:'upstream-claimed',providerReceiptId:'upstream-id',rawTokens:rawProviderTokens({prompt_tokens:10,prompt_tokens_details:{cached_tokens:8}})}};
  let ledger=appendUsage({entries:[],expiredRequests:0,omittedRequests:0},event,'subagent','session',event.budgetPricing,now);
  assert.equal(ledger.entries[0].requests,1);assert.equal(ledger.entries[0].failures,1);assert(ledger.entries[0].cost>0);
  assert.equal(appendUsage(ledger,event,'subagent','session',event.budgetPricing,now),ledger);
  ledger=parseUsageLedger(JSON.stringify(ledger));const audit=ledger.budgetReceipts![0].audit!;
  assert.equal(audit.taskId,'task');assert.equal(audit.attemptId,'attempt');assert.equal(audit.reportedModel,'upstream-claimed');
  assert.equal(audit.selectedProviderId,'chosen');assert.equal(audit.rawTokens!.cached_tokens,8);assert.equal(audit.pricing!.inputPerMillion,2);
});

test('审计详情限512条，财务及去重回执保留，未知取消费用不能显示为免费',()=>{
  const now=Date.now(),day=new Date(now).toISOString().slice(0,10);let ledger={entries:[],expiredRequests:0,omittedRequests:0} as ReturnType<typeof parseUsageLedger>;
  for(let i=0;i<514;i++)ledger=appendUsage(ledger,{requestId:'request-'+i,requestDay:day,providerId:'p',model:'m',probe:false,outcome:'cancelled',durationMs:1},'chat',undefined,undefined,now);
  assert.equal(ledger.budgetReceipts!.length,514);assert.equal(ledger.budgetReceipts!.filter(r=>r.audit).length,512);
  assert.equal(ledger.entries[0].unpricedRequests,514);assert.equal(ledger.entries[0].failureRetryUnknownRequests,514);
});

test('开放续办包往返及Skill格式可读，不携带私有会话/审批/任意路径',()=>{
  const pack={...emptyHandoff(),title:'fixture',objective:'继续开发',rules:['先确认需求'],pending:['补测试'],checks:[{cmd:'npm',args:['test']}],files:[{path:'src/a.ts',fingerprint:'sha256:'+'a'.repeat(64)}]};
  const raw=handoffMarkdown({...pack,secret:'never-export',messages:[{text:'private transcript'}],approvedAll:true} as any);
  assert(!raw.includes('never-export'));assert(!raw.includes('private transcript'));assert(!raw.includes('approvedAll'));
  assert.deepEqual(parseHandoff(raw),pack);assert.match(handoffSkill(pack),/^---\nname: codeghost-project-handoff\ndescription:/);
  assert.deepEqual(compareHandoffFiles(pack,{workspaceIdentity:'new-host',files:[{path:'src/a.ts',fingerprint:'missing'}]}),[{path:'src/a.ts',status:'changed'}]);
  for(const path of ['../a','/etc/passwd','C:/a','.env','.ssh/id_rsa','a\\b'])assert.throws(()=>handoffMarkdown({...pack,files:[{path,fingerprint:'missing'}]}));
  assert.throws(()=>parseHandoff(raw+raw));assert.throws(()=>parseHandoff('x'.repeat(300000)));
});

test('干净Node环境独立读取续办包、核对文件指纹，完全不执行检查命令',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'codeghost-handoff-'));
  try{await writeFile(join(dir,'main.ts'),'fixture');const hash=createHash('sha256').update('fixture').digest('hex');
    const pack={...emptyHandoff(),checks:[{cmd:'must-never-run',args:[]}],files:[{path:'main.ts',fingerprint:'sha256:'+hash}]};
    await writeFile(join(dir,'project.codeghost-handoff.md'),handoffMarkdown(pack));
    const result=spawnSync(process.execPath,['scripts/verify-handoff.mjs',join(dir,'project.codeghost-handoff.md'),dir],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).files[0].status,'same');
    await writeFile(join(dir,'main.ts'),'changed');const changed=spawnSync(process.execPath,['scripts/verify-handoff.mjs',join(dir,'project.codeghost-handoff.md'),dir],{encoding:'utf8'});
    assert.equal(changed.status,2);assert.equal(JSON.parse(changed.stdout).files[0].status,'changed');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('续办导入只创建新草稿种子，不授权项目或启动任务',()=>{
  const state=reducer({...initialState,draftRevision:7,sessionId:'original',workspacePath:'D:/old'},
    {type:'START_NEW_SESSION',payload:{kind:'default',initialPrompt:'reviewed handoff'}});
  assert.equal(state.sessionId,'');assert.equal(state.workspacePath,'');assert.equal(state.draftSeed?.revision,8);
  assert.equal(state.draftSeed?.text,'reviewed handoff');assert.equal(state.sending,false);
});

test('Tasks新扩展只轮询原任务并读取内嵌结果，不重放tools/call或使用旧tasks/result',async()=>{
  const calls:string[]=[];let clock=0;
  const result=await settleMcpTask({resultType:'task',taskId:'t',status:'working',pollIntervalMs:250},async(method)=>{calls.push(method);return{resultType:'complete',taskId:'t',status:'completed',result:{content:[{text:'ok'}]}};},undefined,{now:()=>clock,wait:async ms=>{clock+=ms;}});
  assert.deepEqual(calls,['tasks/get']);assert.equal((result as any).content[0].text,'ok');
  await assert.rejects(settleMcpTask({resultType:'task',taskId:'t',status:'input_required'},async(method)=>{calls.push(method);return{};}),/额外交互/);
  assert.equal(calls.at(-1),'tasks/cancel');
});
