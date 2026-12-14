// Real Agent loop and Node file bridge. SSE/model usage are explicit fixture, not paid-provider proof.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { installGlobals } from '../headless-run.mjs';
const [workspace, mode='cache'] = process.argv.slice(2);
installGlobals(workspace,true);window.__CODEGHOST_TEST__=true;
const { createPersistentKvFixture }=await import('../../src/__tests__/persistent-kv-fixture.ts');
const { saveProviderOverride,saveModelRoutingConfig }=await import('../../src/api/providerConfig.ts');
const { saveAgentSettings,getAgentSettings }=await import('../../src/api/agentSettings.ts');
const { runAgent }=await import('../../src/api/agent.ts');
const { toolCacheRuns }=await import('../../src/api/toolCacheRuns.ts');
const controller=new AbortController();
const original=window.__TAURI_INTERNALS__.invoke;
let reads=0,probes=0,fetches=0;
const file=path.join(workspace,'source.txt');
const before=fs.readFileSync(file);
const wrapped=createPersistentKvFixture(async(command,args)=>{
  if(command==='capture_task_snapshot'){probes++;if(mode==='baseline')throw new Error('explicit unsupported cache host');}
  if(command==='read_file')reads++;
  if(command==='read_project_instructions'||command==='read_scoped_project_instructions')return [];
  return original(command,args);
},new Map());
window.__TAURI_INTERNALS__.invoke=wrapped;window.__TAURI__.core.invoke=wrapped;
saveAgentSettings({...getAgentSettings(),fileReadCacheEnabled:mode!=='settings-off',hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false});
saveProviderOverride('qwen',{enabled:true,models:['fixture'],flagshipModel:'fixture'});
saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:['qwen'],modelOrder:{}});
const requests=[];const updates=[];let round=0;
globalThis.fetch=async(_url,init)=>{
  fetches++;round++;
  if(mode==='settings-toggle'&&fetches===2)saveAgentSettings({...getAgentSettings(),fileReadCacheEnabled:false});
  const body=JSON.parse(init.body);requests.push(body);
  if(mode==='external'&&fetches===2){const stat=fs.statSync(file);fs.writeFileSync(file,'外部已改文件内容 '.repeat(700));fs.utimesSync(file,stat.atime,stat.mtime);}
  const call=mode==='write'&&fetches===3?{name:'write_file',arguments:{path:'source.txt',content:'工具已改文件内容 '.repeat(700)}}:{name:'read_file',arguments:{path:'source.txt'}};
  const delta=round<=(mode==='write'?5:3)?{tool_calls:[{index:0,id:`call-${fetches}`,type:'function',function:{name:call.name,arguments:JSON.stringify(call.arguments)}}]}:{content:'已读取真实文件，重复内容引用已核对'};
  return new Response('data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
const options={providerId:'qwen',model:'fixture',apiKey:'fixture-key',workspacePath:workspace,
  mode:'fullauto',maxIterations:7,maxContextTokens:200000,allowedTools:mode==='write'?['read_file','write_file']:['read_file'],autoVerifyAfterEdits:false,scopedProjectRulesEnabled:false,
  signal:mode==='abort'?controller.signal:undefined,
  onToolCall:(call,result)=>{updates.push({name:call.name,success:result.success,cache:result.cache,result:result.result});if(mode==='abort')controller.abort();}};
let result,rejected;
try{result=await runAgent('读取同一个文件三次后总结',options);}catch(error){if(mode!=='abort')throw error;rejected=error.message;}
const {sessionFileCache}=await import('../../src/api/sessionFileCache.ts');
let closeout;
if(mode==='closeout-error'||mode==='closeout-abort'){
  saveAgentSettings({...getAgentSettings(),hooksEnabled:true,hooks:[{id:'closeout',name:'closeout',event:'task_complete',kind:'prompt',promptText:'fixture closeout',enabled:true,timeoutSeconds:1,failurePolicy:'continue'}]});
  round=0;
  try{await runAgent('读取文件后完成',{...options,sessionId:'closeout-session',signal:controller.signal,onHook:()=>{if(mode==='closeout-error')throw Error('closeout observer');controller.abort();}});}
  catch(error){closeout={error:error.message,idle:sessionFileCache.getSnapshot()};}
}
const lastToolMessages=requests.at(-1).messages.filter(item=>item.role==='tool');
const last=lastToolMessages.map(item=>String(item.content));
const output={mode,reads,probes,fetches,closeout,result:result?{text:result.text,toolCalls:result.toolCalls,stats:result.toolCacheStats}:undefined,rejected,updates,
  runSnapshot:toolCacheRuns.getSnapshot(),
  lastToolBodyChars:last.reduce((sum,text)=>sum+text.length,0),lastToolBodies:last,lastToolMessages,
  estimatedToolTokens:last.reduce((sum,text)=>sum+Math.ceil(text.length/4),0),
  unchanged:fs.readFileSync(file).equals(before),sha256:createHash('sha256').update(before).digest('hex')};
if(mode==='settings-toggle'){
  const start={reads,probes,fetches};round=0;
  const next=await runAgent('下一工具运行关闭缓存',options);
  output.next={reads:reads-start.reads,probes:probes-start.probes,fetches:fetches-start.fetches,stats:next.toolCacheStats};
  output.runSnapshot=toolCacheRuns.getSnapshot();
}
if(mode==='cross-turn'){
  const {sessionFileCache}=await import('../../src/api/sessionFileCache.ts');
  const turns=[];
  for(const [index,sessionId] of ['cross-turn-session','cross-turn-session','other-session','cross-turn-session','cross-turn-session'].entries()){
    if(index===3){const stamp=fs.statSync(file);fs.writeFileSync(file,'跨轮次外部修改 '.repeat(700));fs.utimesSync(file,stamp.atime,stamp.mtime);}
    if(index===4)saveAgentSettings({...getAgentSettings(),fileReadCacheEnabled:false});
    const start={reads,probes,fetches};round=0;
    const next=await runAgent('再次读取同一文件三次后总结',{...options,sessionId});
    const firstTool=requests[start.fetches+1].messages.find(item=>item.role==='tool');
    turns.push({reads:reads-start.reads,probes:probes-start.probes,fetches:fetches-start.fetches,stats:next.toolCacheStats,
      firstBody:firstTool.content,idle:sessionFileCache.getSnapshot()});
  }
  output.turns=turns;
  output.runSnapshot=toolCacheRuns.getSnapshot();
}
if(process.send)await new Promise(resolve=>process.send(output,resolve));else process.stdout.write(JSON.stringify(output));
if(process.connected)process.disconnect();
