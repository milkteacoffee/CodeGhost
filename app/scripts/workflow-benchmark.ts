/** Synthetic schedule/quality experiment. No credentials, models, paid requests or production data. */
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { SubAgentScheduler } from '../src/api/subAgents';
import type { AgentRunResult } from '../src/api/agent';
import { mkdir,writeFile } from 'node:fs/promises';
const run=async(parallel:number,model:string)=>{
  let active=0,peak=0;
  const started=performance.now(),scheduler=new SubAgentScheduler({maxParallelRuns:parallel,readOnly:true,executor:async(instruction)=>{
    peak=Math.max(peak,++active);await new Promise(resolve=>setTimeout(resolve,15));active--;
    return {providerId:'synthetic',model,text:instruction,thinking:'',usage:{inputTokens:10,outputTokens:2},usageByRoute:[],contextTokens:12,switched:false,toolCalls:1,successfulToolCalls:1,rejectedCalls:0,mutated:false} as AgentRunResult;
  }});
  scheduler.addTasks(['inspect-docs','find-references','summarize-notes'].map((id)=>({id,title:id,instruction:id,workspacePath:'D:/synthetic-benchmark'})));
  const tasks=await scheduler.run(()=>({providerId:'synthetic',model,mode:'autoedit'}));
  if(tasks.some(t=>t.status!=='completed'))throw Error('synthetic task quality failed');
  const qualityHash=createHash('sha256').update(tasks.map(t=>t.result!.text).sort().join('\n')).digest('hex');
  return{model,parallel,peak,durationMs:performance.now()-started,qualityHash,requests:tasks.length,inputTokens:30,outputTokens:6};
};
const rows=[];
for(let repetition=0;repetition<5;repetition++)for(const [parallel,model]of [[1,'main-fixture'],[3,'main-fixture'],[3,'economy-fixture']] as const)rows.push({repetition,...await run(parallel,model)});
if(new Set(rows.map(row=>row.qualityHash)).size!==1)throw Error('quality differs across configurations');
const report={scope:'synthetic-orchestration-only',paidRequests:0,realProviderComparison:'not_run',repetitions:5,qualityStable:true,
  limitation:'Controlled executor latency and synthetic tokens; no claim about model quality, actual prices, market rank or real task acceleration.',rows};
await mkdir('../.dgb-local/v5-20261126',{recursive:true});await writeFile('../.dgb-local/v5-20261126/workflow-benchmark.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
