// Real temporary Git/files/Agent. Provider SSE/usage and revoked-auth test are explicitly injected.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { installGlobals } from '../headless-run.mjs';
const [workspace,tool='list_dir',mode='on']=process.argv.slice(2);
const git=(...args)=>{const r=spawnSync('git',['-C',workspace,...args],{encoding:'utf8',windowsHide:true});if(r.status!==0)throw new Error(r.stderr);return r.stdout;};
if(mode==='remove'&&tool==='list_dir')fs.mkdirSync(path.join(workspace,'observed'));
if(tool==='git_status'){git('init','--quiet');for(let i=0;i<30;i++)fs.writeFileSync(path.join(workspace,`untracked-${i}.txt`),'actual');}
else if(tool==='git_diff'){
  git('init','--quiet');git('config','user.name','CodeGhost Fixture');git('config','user.email','fixture@example.invalid');
  fs.mkdirSync(path.join(workspace,'src'));
  const baseline=Array.from({length:80},(_,i)=>`export const baseline${i} = '${'original '.repeat(4)}';`).join('\n')+'\n';
  fs.writeFileSync(path.join(workspace,'src','real.ts'),baseline);
  git('add','--','src/real.ts');git('commit','--quiet','-m','fixture baseline');
  fs.writeFileSync(path.join(workspace,'src','real.ts'),Array.from({length:80},(_,i)=>`export const working${i} = '${'changed '.repeat(4)}';`).join('\n')+'\n');
}
else if(tool==='git_list_branches'){
  git('init','--quiet','--initial-branch=main');
  git('config','user.name','CodeGhost Fixture');git('config','user.email','fixture@example.invalid');
  git('config','commit.gpgsign','false');git('config','core.hooksPath','.git/fixture-hooks-disabled');
  fs.writeFileSync(path.join(workspace,'README.md'),'Actual isolated branch fixture');
  git('add','--','README.md');git('commit','--quiet','-m','fixture branch baseline');
  for(let index=0;index<30;index++)git('branch','fixture-'+index);
}
else if(tool==='git_list_files'){
  git('init','--quiet');fs.mkdirSync(path.join(workspace,'src'));
  for(let i=0;i<30;i++)fs.writeFileSync(path.join(workspace,'src',`file-${i}.ts`),'actual');
}
else {for(let i=0;i<30;i++)fs.writeFileSync(path.join(workspace,`file-${i}.txt`),'actual');}
installGlobals(workspace,true);window.__CODEGHOST_TEST__=true;
const {createPersistentKvFixture}=await import('../../src/__tests__/persistent-kv-fixture.ts');
const {getAgentSettings,saveAgentSettings}=await import('../../src/api/agentSettings.ts');
const {saveProviderOverride,saveModelRoutingConfig}=await import('../../src/api/providerConfig.ts');
const {toolCacheRuns}=await import('../../src/api/toolCacheRuns.ts');
const {runAgent}=await import('../../src/api/agent.ts');
const {markStopUnconfirmed}=await import('../../src/api/executionFailure.ts');
const {executeHeadless}=await import('../../src/api/headless.ts');
const controller=new AbortController();
const stopFact={kind:'git_stop_unconfirmed',operation:'fresh-status',cleanup_timeout_ms:2000,process_exited:false,stdout_eof:false,stderr_eof:false,close_received:false,stream_error:false,kill_error:'explicit fixture'};
const original=window.__TAURI_INTERNALS__.invoke;let queries=0,probes=0,fetches=0,revoked=false,round=0;
const invoke=createPersistentKvFixture(async(command,args)=>{
  if(command==='get_api_key')return 'explicit-fixture-key';
  if(command==='capture_task_snapshot')probes++;
  if(command===tool){queries++;if(revoked){if(mode==='stop'){controller.abort();throw markStopUnconfirmed(new Error('explicit fresh stop fixture'),stopFact);}throw new Error('明确注入撤权边界');}}
  if(command==='read_project_instructions'||command==='read_scoped_project_instructions')return [];
  return original(command,args);
},new Map());window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
saveAgentSettings({...getAgentSettings(),fileReadCacheEnabled:false,directoryReadCacheEnabled:false,readOnlyOutputReuseEnabled:mode!=='off',hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false});
saveProviderOverride('qwen',{enabled:true,models:['fixture'],flagshipModel:'fixture'});
saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:['qwen'],modelOrder:{}});
let finalMessages=[];const events=[];
globalThis.fetch=async(_url,init)=>{
  fetches++;round++;const body=JSON.parse(init.body);
  if(fetches===2){
    if(mode==='change'){
      if(tool==='git_diff')fs.appendFileSync(path.join(workspace,'src','real.ts'),'// external diff change\n');
      else if(tool==='git_list_branches')git('branch','fixture-created-late');
      else fs.writeFileSync(path.join(workspace,'outside-created.txt'),'external-created');
      if(tool==='git_status')git('add','untracked-0.txt');
    }
    if(mode==='head'&&tool==='git_list_branches')git('checkout','--quiet','fixture-0');
    if(mode==='upstream'&&tool==='git_list_branches'){
      git('config','branch.main.remote','.');git('config','branch.main.merge','refs/heads/fixture-0');
    }
    if(mode==='revoke'||mode==='stop')revoked=true;
    if(mode==='remove') { if(tool==='list_dir')fs.renameSync(path.join(workspace,'observed'),path.join(workspace,'removed-observed'));else fs.renameSync(path.join(workspace,'.git'),path.join(workspace,'.git-retained')); }
    if(mode==='toggle')saveAgentSettings({...getAgentSettings(),readOnlyOutputReuseEnabled:false});
  }
  if(round===4)finalMessages=body.messages.filter(m=>m.role==='tool').map(m=>({id:m.tool_call_id,content:m.content}));
  const args=tool==='list_dir'?{path:mode==='remove'?'observed':'.'}
    :tool==='git_diff'?{repo_path:'.',file_path:'src/real.ts',staged:false}
    :tool==='git_list_files'?{repo_path:'.',limit:20000}
    :tool==='git_list_branches'?{repo_path:'.',limit:2000}:{repo_path:'.'};
  const delta=round<=3?{tool_calls:[{index:0,id:'query-'+round,type:'function',function:{name:tool,arguments:JSON.stringify(args)}}]}:{content:'真实只读结果已观察'};
  return new Response('data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
const options={providerId:'qwen',model:'fixture',apiKey:'fixture-key',workspacePath:workspace,mode:'fullauto',maxIterations:5,maxContextTokens:200000,allowedTools:[tool],autoVerifyAfterEdits:false,scopedProjectRulesEnabled:false,onToolCall:(call,result)=>events.push({name:call.name,success:result.success,cache:result.cache,result:result.result,error:result.error})};
if(mode==='stop'){
  const terminal=await executeHeadless({prompt:'三次查询状态',workspace,allowWrite:false,outputFormat:'json',providerId:'qwen',model:'fixture',maxRounds:5},{signal:controller.signal,resolveModel:()=>({providerId:'qwen',model:'fixture',apiKey:'explicit-fixture-key'})});
  const summary={tool,mode,queries,probes,fetches,terminal,runs:toolCacheRuns.getSnapshot()};
  if(process.send)await new Promise(resolve=>process.send(summary,resolve));else process.stdout.write(JSON.stringify(summary));
  if(process.connected)process.disconnect();
}else{
const result=await runAgent('三次查询只读状态并总结',options);
const summary={tool,mode,queries,probes,fetches,stats:result.toolCacheStats,events,finalMessages,bodyChars:finalMessages.reduce((n,m)=>n+m.content.length,0),runs:toolCacheRuns.getSnapshot()};
if(mode==='toggle'){const before=queries;round=0;const next=await runAgent('下一轮设置已关闭',options);summary.next={queries:queries-before,stats:next.toolCacheStats};summary.runs=toolCacheRuns.getSnapshot();}
if(process.send)await new Promise(resolve=>process.send(summary,resolve));else process.stdout.write(JSON.stringify(summary));
if(process.connected)process.disconnect();
}
