import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../design.css';import '../globals.css';
import {HandoffDialog} from '../components/HandoffDialog';
import {UsageRequestAudit} from '../components/UsageRequestAudit';
import {ReviewGitFiles} from '../components/ReviewGitFiles';
import {McpServerDetails} from '../components/McpServerDetails';
import {newMcpServer} from '../api/agentSettings';
import {emptyHandoff,handoffMarkdown,handoffPrompt,parseHandoff,type HandoffPackage} from '../api/handoff';
import type {Session} from '../data/types';
const exports:Array<{path:string;content:string}>=[];let changed=false;
const baseline={fingerprint:'a'.repeat(64),scope:'non-ignored-workspace',files:1,capturedAt:1,runtimeId:'b'.repeat(64),environmentFingerprint:'c'.repeat(64),mutationRevision:'d'.repeat(64)};
const invoke=async(cmd:string,args:any)=>{
  if(cmd==='workspace_code_version')return{...baseline,mutationRevision:changed?'e'.repeat(64):baseline.mutationRevision};
  if(cmd==='plugin:dialog|save')return'C:/qa/project.codeghost-handoff.md';
  if(cmd==='capture_task_snapshot')return{workspaceIdentity:'fixture',files:args.paths.map((path:string)=>({path,fingerprint:'sha256:'+'f'.repeat(64)}))};
  if(cmd==='export_session_markdown'){exports.push({path:args.path,content:args.content});return;}
  if(cmd==='mcp_list_servers')return[];
  throw Error('Unexpected fixture IPC '+cmd);
};
Object.assign(window,{__CODEGHOST_TEST__:true,__TAURI__:{core:{invoke}},__TAURI_INTERNALS__:{invoke},v5:{exports,changeVersion:()=>{changed=true;window.dispatchEvent(new Event('focus'));}}});
const session={id:'fixture',title:'修复本地任务',messages:[{t:'text',text:'PRIVATE_TRANSCRIPT_MUST_NOT_EXPORT'}]} as Session;
const verification={status:'passed' as const,exitCode:0,codeVersion:baseline as any,evidenceScope:{runId:'run',paths:['src/main.ts'],basis:'approved-plan' as const,recordedAt:new Date().toISOString()}};
export function Fixture(){
  const[open,setOpen]=useState(false),[imported,setImported]=useState<HandoffPackage>(),[prompt,setPrompt]=useState('原草稿'),[mcp,setMcp]=useState({...newMcpServer(),transport:'http' as const});
  return <div id="app" data-theme="dark" style={{display:'block',minHeight:'100vh',padding:32,background:'var(--canvas)',color:'var(--ink)'}}><main style={{maxWidth:960,margin:'auto'}}>
    <h1>CodeGhost 0.0.5.0 · 可核对的交付</h1><p>隔离合成场景，不访问个人数据或真实供应商。</p>
    <section><h2>检查归属</h2><ReviewGitFiles files={[{path:'src/main.ts',unstaged:true,staged:false},{path:'src/unknown.ts',unstaged:true,staged:false}] as any} verification={verification} workspacePath="C:/qa" onSelect={()=>{}} /></section>
    <section><h2>开放续办</h2><button id="export" onClick={()=>setOpen(true)}>制作续办包</button><button id="import" onClick={()=>setImported(parseHandoff(exports.at(-1)?.content??handoffMarkdown({...emptyHandoff(),objective:'读取后继续',files:[]})))}>导入审阅</button><textarea aria-label="现有草稿" value={prompt} onChange={e=>setPrompt(e.target.value)} /></section>
    <section><h2>请求对账</h2><UsageRequestAudit ledger={{expiredRequests:0,omittedRequests:0,entries:[{day:new Date().toISOString().slice(0,10),providerId:'fixture',model:'small',sessionIds:[]} as any],budgetReceipts:[{requestId:'request-fixture',day:new Date().toISOString().slice(0,10),cost:.01,uncertaintyUnits:1,audit:{selectedProviderId:'fixture',selectedModel:'large',providerId:'fixture',model:'small',routeReason:'model-fallback',outcome:'failure',retryAttempt:1,taskId:'task-1',attemptId:'attempt-1',reportedModel:'provider-claimed'}}]}} /></section>
    <section><h2>MCP实验兼容</h2><McpServerDetails server={mcp} onChange={patch=>setMcp(p=>({...p,...patch}))} /></section>
    {open&&<HandoffDialog session={session} workspacePath="C:/qa" onClose={()=>setOpen(false)} />}
    {imported&&<HandoffDialog imported={imported} workspacePath="C:/qa" onClose={()=>setImported(undefined)} onImport={pack=>{setPrompt(handoffPrompt(pack));setImported(undefined);}} />}
  </main></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
