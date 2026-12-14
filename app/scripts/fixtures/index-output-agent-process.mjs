// Actual native Rust index/files/Agent. SSE, credentials and stop/revocation are explicit fixtures.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installGlobals } from '../headless-run.mjs';
const [workspace,tool='project_overview',mode='on']=process.argv.slice(2);
process.env.CODEGHOST_NATIVE_EXE ||= fileURLToPath(new URL('../../src-tauri/target/debug/codeghost.exe',import.meta.url));
if(!fs.existsSync(process.env.CODEGHOST_NATIVE_EXE))throw new Error('Actual Rust inspect executable missing');
fs.mkdirSync(path.join(workspace,'src'),{recursive:true});
fs.writeFileSync(path.join(workspace,'src/main.ts'),'export function baseAlpha(){ return 1; }\n'+Array.from({length:25},(_,i)=>`export function alpha${i}(){ return baseAlpha(); }`).join('\n')+'\n');
fs.writeFileSync(path.join(workspace,'package.json'),JSON.stringify({name:'actual-index-fixture',main:'src/main.ts',dependencies:Object.fromEntries(Array.from({length:22},(_,i)=>['dependency-'+i,'1.0.'+i]))}));
installGlobals(workspace,true);window.__CODEGHOST_TEST__=true;
const {createPersistentKvFixture}=await import('../../src/__tests__/persistent-kv-fixture.ts');
const {getAgentSettings,saveAgentSettings}=await import('../../src/api/agentSettings.ts');
const {saveProviderOverride,saveModelRoutingConfig}=await import('../../src/api/providerConfig.ts');
const {runAgent}=await import('../../src/api/agent.ts');
const {executeHeadless}=await import('../../src/api/headless.ts');
const {markStopUnconfirmed}=await import('../../src/api/executionFailure.ts');
const {inspectCode}=await import('../native-code-bridge.mjs');
const args={search_symbols:{query:'alpha',max_results:20},find_references:{symbol:'baseAlpha',max_results:20},search_code:{query:'baseAlpha',limit:10,path_prefix:'src'},project_overview:{max_depth:2},call_hierarchy:{symbol:'baseAlpha',direction:'incoming',max_depth:1,limit:20}}[tool];
if(!args)throw new Error('Unsupported fixture tool');
// Prime persistent derived index. No metadata editing or model-output fabrication.
await inspectCode(workspace,{operation:'refresh'});
const original=window.__TAURI_INTERNALS__.invoke;
const observed=[];let queries=0,probes=0,fetches=0,revoked=false;
const controller=new AbortController();
const stopFact={kind:'git_stop_unconfirmed',operation:'index-query-fixture',cleanup_timeout_ms:2000,process_exited:false,stdout_eof:false,stderr_eof:false,close_received:false,stream_error:false,kill_error:'explicit stop fixture'};
const invoke=createPersistentKvFixture(async(command,arguments_)=>{
  if(command==='get_api_key')return 'explicit-fixture-key';
  if(command==='capture_task_snapshot')probes++;
  if(command==='code_intelligence'){
    queries++;
    if(revoked){if(mode==='stop'){controller.abort();throw markStopUnconfirmed(new Error('explicit index-stop fixture'),stopFact);}throw new Error('explicit revoked index fixture');}
    const result=await original(command,arguments_);observed.push(structuredClone(result));return result;
  }
  if(command==='read_project_instructions'||command==='read_scoped_project_instructions')return [];
  return original(command,arguments_);
},new Map());window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
saveAgentSettings({...getAgentSettings(),fileReadCacheEnabled:false,readOnlyOutputReuseEnabled:mode!=='off'&&mode!=='budget-off',hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false});
saveProviderOverride('qwen',{enabled:true,models:['fixture'],flagshipModel:'fixture'});
saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:['qwen'],modelOrder:{}});
let finalMessages=[],finalRequest;const events=[],contextEvents=[];
const contextLimit=mode==='context'?Number(process.argv[5]||12000):200000;
globalThis.fetch=async(_url,init)=>{
  fetches++;const body=JSON.parse(init.body);
  if(fetches===2){
    if(mode==='change'||mode==='budget-change')fs.writeFileSync(path.join(workspace,'src/changed.ts'),'export function alphaExternal(){ return baseAlpha(); }\n');
    if(mode==='preserve-mtime'){
      const source=path.join(workspace,'src/main.ts');const stamp=fs.statSync(source);
      fs.writeFileSync(source,fs.readFileSync(source,'utf8').replaceAll('baseAlpha','baseOmega'));
      fs.utimesSync(source,stamp.atime,stamp.mtime);
    }
    if(mode==='revoke'||mode==='stop')revoked=true;
  }
  const budgetMode=mode.startsWith('budget');
  if(fetches===(mode==='context'?7:budgetMode?3:4)){finalRequest=body.messages;finalMessages=body.messages.filter(m=>m.role==='tool').map(m=>({id:m.tool_call_id,content:m.content}));}
  let delta;
  if(budgetMode&&fetches<=2){
    const count=fetches===1?1:12;
    delta={tool_calls:Array.from({length:count},(_,index)=>({index,id:`budget-${fetches}-${index}`,type:'function',function:{name:tool,arguments:JSON.stringify(args)}}))};
  }else delta=!budgetMode&&fetches<=(mode==='context'?6:3)?{tool_calls:[{index:0,id:'index-'+fetches,type:'function',function:{name:tool,arguments:JSON.stringify(args)}}]}:{content:'真实索引结果已观察，精度和省略边界保留'};
  return new Response('data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
const options={providerId:'qwen',model:'fixture',apiKey:'explicit-fixture-key',workspacePath:workspace,mode:'fullauto',maxIterations:mode==='context'?8:5,maxContextTokens:contextLimit,onContextCompacted:event=>contextEvents.push(event),allowedTools:[tool],autoVerifyAfterEdits:false,scopedProjectRulesEnabled:false,onToolCall:(call,result)=>events.push({name:call.name,success:result.success,cache:result.cache,result:result.result,error:result.error})};
let result,terminal;
if(mode==='stop')terminal=await executeHeadless({prompt:'查询真实索引',workspace,allowWrite:false,outputFormat:'json',model:'fixture',maxRounds:5},{signal:controller.signal,resolveModel:()=>({providerId:'qwen',model:'fixture',apiKey:'explicit-fixture-key'})});
else result=await runAgent('三次相同索引查询后总结',options);
const summary={tool,mode,workspace,queries,probes,fetches,stats:result?.toolCacheStats,terminal,events,observed,finalMessages,bodyChars:finalMessages.reduce((n,m)=>n+m.content.length,0),indexBoundary:'Actual Rust native inspect and files; derived index timestamps/warnings are not stripped; SSE/usage and stop/revoke fixtures explicit'};
if(mode==='context'){
  const {prepareContextWindow}=await import('../../src/api/agentContextWindow.ts');
  const {indexOutputText}=await import('../../src/api/indexOutputProtocol.ts');
  const sources=new Map(),messages=[];
  for(const message of finalRequest){
    if(message.role==='tool')continue;
    if(message.tool_calls){
      const exchange=message.tool_calls.map(call=>{
        const content=finalRequest.find(m=>m.role==='tool'&&m.tool_call_id===call.id).content;
        const wire=JSON.parse(content);if(wire.body_id)sources.set(wire.body_id,wire.stable_body);
        const stable=wire.stable_body??sources.get(wire.body_reference);
        const full=indexOutputText(tool,wire.body_id??wire.body_reference,{body:stable,index:wire.latest_index});
        return {call:{id:call.id,name:call.function.name,arguments:JSON.parse(call.function.arguments)},content:full,isError:false};
      });messages.push({role:'assistant',content:message.content??'',toolExchange:exchange});
    }else messages.push({role:message.role,content:message.content});
  }
  const task=messages.find(m=>m.role==='user'&&m.content==='三次相同索引查询后总结');
  const baseline=prepareContextWindow(messages,contextLimit,new Set([task]));
  summary.contextEvents=contextEvents;summary.contextLimit=contextLimit;summary.retainedTask=!!task;
  summary.baselineWindow={compaction:baseline.compaction};
}
if(process.send)await new Promise(resolve=>process.send(summary,resolve));else process.stdout.write(JSON.stringify(summary));
if(process.connected)process.disconnect();
