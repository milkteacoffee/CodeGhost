import { useEffect,useState,useRef } from 'react';
import { LanguageServerManager } from '../components/LanguageServerManager';
import type { LanguageServerConfig } from '../api/agentSettings';
import { request } from './protocol';
import { PanelState } from './PanelState';
import { useAutoSave } from '../components/useAutoSave';
import { AutoSaveIndicator } from '../components/AutoSaveIndicator';
const runtime=async()=>({scope:'execution-process',servers:[]});
interface Configuration {revision:string;languageServers:LanguageServerConfig[]}
export function LanguageServers({workspacePath,onMcp}:{workspacePath:string;onMcp:()=>void}){
  const [configuration,setConfiguration]=useState<Configuration>();const [error,setError]=useState('');
  const save=useAutoSave();const revision=useRef('');
  const load=()=>request<Configuration>('inspect',{operation:'workspace',payload:{action:'languageServers'}}).then(value=>{revision.current=value.revision;setConfiguration(value);}).catch(cause=>setError(String(cause)));
  useEffect(()=>{let active=true;void request<Configuration>('inspect',{operation:'workspace',payload:{action:'languageServers'}}).then(value=>{if(active){revision.current=value.revision;setConfiguration(value);}},cause=>{if(active)setError(String(cause));});return()=>{active=false;};},[workspacePath]);
  if(!configuration)return <PanelState title={error?'语言服务器配置读取失败':'正在读取语言服务器配置'} description={error} onRetry={()=>void load()}/>;
  return <div onBlurCapture={()=>void save.flush()}><AutoSaveIndicator status={save.status} error={save.error}/>{save.status==='error'&&<button type="button" className="btn" onClick={()=>void save.retry()}>重试保存语言服务器</button>}<LanguageServerManager workspacePath={workspacePath} servers={configuration.languageServers} runtime={runtime} onMcp={onMcp} onChange={servers=>{
    setConfiguration({...configuration,languageServers:servers});
    save.schedule(JSON.stringify(servers),async()=>{
      const next=await request<Configuration>('inspect',{operation:'workspace',payload:{action:'saveLanguageServers',revision:revision.current,servers}});revision.current=next.revision;
    },'languageServers');
  }}/></div>;
}
