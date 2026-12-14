import React,{useState,useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import '../design.css';import '../globals.css';
import {CodeIntelligenceSettings} from '../components/CodeIntelligenceSettings';
import {AppearanceSettings} from '../components/AppearanceSettings';
import {ComposerSurface,ComposerToolbar} from '../components/ComposerFrame';
import {ModelPicker,ModePicker} from '../ideWorkbench/ComposerPickers';
import '../ideWorkbench/workbench.css';
import '../ideWorkbench/narrow-layout.css';
import {DEFAULT_APPEARANCE,type AppearancePreferences,resolveAppearance,normalizeAppearanceOptions} from '../api/appearance';
import type {CodeWorkspaceReport} from '../api/codeWorkspace';
import {LanguageServerManager} from '../components/LanguageServerManager';
import type {LanguageServerConfig} from '../api/agentSettings';

const fixture={calls:[] as Array<{workspace:string;command:string}>,fail:false,slow:false,refreshes:[] as boolean[],saved:undefined as AppearancePreferences|undefined,
  lsp:{scope:'current-host',servers:[] as Array<{id:string;status:'running'|'stopped'|'crashed';memoryBytes:number|null}>},lspFailure:false,configured:0,serverId:''};
Object.assign(window,{__codeConsole:fixture});
const defaultReport=(workspace:string):CodeWorkspaceReport=>({workspacePath:workspace,index:{workspace_path:workspace,files:0,symbols:0,lines:0,changed_files:0,last_updated_ms:0},
  policy:{algorithm:'keyword',deduplicate:true,threshold:0,ignoreRules:'node_modules/\n.env\ndist/\n*.lock'},policyRevision:'0',frameworks:[],vectorAvailable:false,networkRequests:0});
const reports=new Map<string,CodeWorkspaceReport>();
const symbolQueries=new Map<string,Set<string>>();
const transport=async(workspace:string,payload:Record<string,unknown>)=>{
  fixture.calls.push({workspace,command:String(payload.command)});
  if(fixture.slow)await new Promise(resolve=>setTimeout(resolve,250));
  if(fixture.fail)throw new Error('独立夹具读取失败，原数据保留');
  const result=reports.get(workspace)??defaultReport(workspace);reports.set(workspace,result);
  if(payload.command==='rebuild'){
    result.index={...result.index,files:4,lines:200,symbols:12,last_updated_ms:Date.now(),languages:[
      {language:'TypeScript',support:'exact',files:3,symbols:10,heuristic_files:0,limited_files:0},
      {language:'Python',support:'exact',files:1,symbols:2,heuristic_files:0,limited_files:0}],warnings:['合成扫描限制'],skipped_files:1};result.frameworks=['React','FastAPI'];
  }
  if(payload.command==='savePolicy'){result.policy=payload.policy as CodeWorkspaceReport['policy'];result.policyRevision=String(Number(result.policyRevision)+1);}
  if(payload.command==='clear'||payload.command==='savePolicy')result.index={...result.index,files:0,lines:0,symbols:0,last_updated_ms:0,languages:[]};
  if(payload.command==='preview'){
    const query=String(payload.query??'');const seen=symbolQueries.get(workspace)??new Set<string>();
    const hits=result.index.symbol_query_cache_hits??0;const misses=result.index.symbol_query_cache_misses??0;
    if(seen.has(query))result.index={...result.index,symbol_query_cache_hits:hits+1};
    else {seen.add(query);symbolQueries.set(workspace,seen);result.index={...result.index,symbol_query_cache_misses:misses+1};}
  }
  if(payload.command==='preview')result.results={items:payload.query==='absent'?[]:[{relative_path:'src/fixture.ts',line:3,score:1,snippet:'export function fixture() {}'}],note:'合成UI回执；真实索引由原生测试单独验证'};
  return structuredClone(result);
};
export function ConsoleFixture(){
  const [workspace,setWorkspace]=useState('D:/fixture/console');
  const [appearance,setAppearance]=useState<AppearancePreferences>({themeMode:'dark',themeColor:'',accentColor:'#3b82f6',appearance:DEFAULT_APPEARANCE});
  const [servers,setServers]=useState<LanguageServerConfig[]>([]);
  useEffect(()=>{fixture.serverId=servers[0]?.id??'';},[servers]);
  const [model,setModel]=useState('fixture');const [mode,setMode]=useState('confirm-changes');
  useEffect(()=>{const select=(event:Event)=>setWorkspace((event as CustomEvent<string>).detail);window.addEventListener('fixture-workspace',select);return()=>window.removeEventListener('fixture-workspace',select);},[]);
  useEffect(()=>{const app=document.getElementById('app')!;const values=resolveAppearance(appearance,true);for(const [key,value] of Object.entries(values))app.style.setProperty(key,value);
    app.dataset.theme=appearance.themeMode==='light'?'light':'dark';fixture.saved=appearance;},[appearance]);
  return <main className="settings-workspace modal-settings cg-settings-system" style={{display:'block',width:'100%',maxWidth:896,margin:'0 auto',padding:12,overflow:'auto',height:'100vh'}}>
    <section aria-label="外观夹具"><h1>外观</h1><AppearanceSettings value={appearance} onChange={patch=>setAppearance(previous=>({...previous,...patch,appearance:normalizeAppearanceOptions({...previous.appearance,...patch.appearance})}))}/></section>
    <section aria-label="代码智能夹具" style={{marginTop:20}}><h1>代码智能</h1><CodeIntelligenceSettings workspacePath={workspace} transport={transport}/>
      <LanguageServerManager workspacePath={workspace} servers={servers} onChange={setServers} runtime={async(_workspace,id)=>{
        if(fixture.lspFailure)throw new Error('合成状态读取失败');
        if(id)fixture.lsp.servers=fixture.lsp.servers.filter(server=>server.id!==id);
        return structuredClone(fixture.lsp);
      }}/></section>
    <section aria-label="输入框夹具" className="ide-workbench" style={{height:'auto',marginTop:20}}><ComposerSurface><textarea aria-label="任务输入框" placeholder="输入需求…"/>
      <ComposerToolbar className="ide-input-tools"><ModelPicker configuration={{revision:'fixture',providers:[{id:'fixture',name:'合成供应商',enabled:true,hasKey:true,baseUrl:'https://fixture.invalid',protocol:'openai',models:[{id:'fixture',routeRevision:'fixture'},{id:'other',routeRevision:'other'}]}],availableProviders:[]}}
        value={{providerId:'fixture',model}} reasoning="" disabled={false} running={false} english={false} onChange={(_,value)=>setModel(value)} onReasoning={()=>{}} onConfigure={()=>{fixture.configured++;}}
        onRefresh={async catalog=>{fixture.refreshes.push(Boolean(catalog));}}/><ModePicker value={mode} onChange={setMode} disabled={false} english={false}/><button type="button" className="send-action" aria-label="发送任务">↑</button></ComposerToolbar>
    </ComposerSurface></section>
  </main>;
}
createRoot(document.getElementById('app')!).render(<ConsoleFixture/>);
