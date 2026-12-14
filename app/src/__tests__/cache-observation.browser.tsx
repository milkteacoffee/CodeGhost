import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CacheObservations } from '../components/CacheObservations';
import { createCacheObservationTracker } from '../api/cacheTelemetry';
import { DEFAULT_APPEARANCE, resolveAppearance } from '../api/appearance';
import type { UsageBudgetReceipt } from '../api/usageBudgetReceipt';
import '../design.css';
import '../globals.css';
import { toolCacheRuns } from '../api/toolCacheRuns';
import { observeExternalAgentUsage } from '../api/externalAgentUsage';

function receipt(id:string,model:string,task:string,outcome:'success'|'failure'|'cancelled',input:number,read?:number):UsageBudgetReceipt {
  const tracker=createCacheObservationTracker('openai');tracker.read({prompt_tokens:input,...(read===undefined?{}:{cached_tokens:read})});
  return {requestId:id,day:'2026-12-11',cost:0,uncertaintyUnits:0,audit:{selectedProviderId:'fixture',selectedModel:model,
    providerId:'fixture',model,taskId:task,routeReason:'selected',retryAttempt:0,outcome,cache:tracker.snapshot()}};
}
const original=[receipt('a','one','task-a','success',100,90),receipt('b','two','task-a','failure',900,90),
  receipt('c','two','task-b','cancelled',100),receipt('d','three','task-b','failure',100,110)];
export function CacheObservationFixture(){
  const [rows,setRows]=useState(original);
  Object.assign(window,{__cacheFixture:{cli:()=>observeExternalAgentUsage('codex',{runId:'synthetic-cli',probe:false,timedOut:false,outputOmitted:true,
    snapshot:{running:false,exit_code:0,stdout:JSON.stringify({type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:80,output_tokens:5}}),stderr:''}}),
    local:()=>{const run=toolCacheRuns.begin(true);run.finish({hits:2,misses:1,invalidations:0,entries:1,bytes:12,references:3,avoidedChars:12000,freshChecks:4,freshMatches:2,executionHits:1});},empty:()=>setRows([]),restore:()=>setRows(original),theme:(theme:'dark'|'light')=>{
    const app=document.getElementById('app')!;app.dataset.theme=theme;
    for(const [key,value] of Object.entries(resolveAppearance({...DEFAULT_APPEARANCE,themeMode:theme},true)))app.style.setProperty(key,value);
  }}});
  return <main className="settings-workspace modal-settings cg-settings-system" style={{display:'block',width:'100%',padding:16,overflow:'auto',height:'100vh'}}>
    <CacheObservations receipts={rows}/></main>;
}
createRoot(document.getElementById('app')!).render(<CacheObservationFixture/>);
