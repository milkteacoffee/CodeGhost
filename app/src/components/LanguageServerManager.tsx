import { useEffect, useState, useRef } from 'react';
import { Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { isAutomaticallyManagedLanguageServer, newLanguageServer, type LanguageServerConfig } from '../api/agentSettings';
import { SettingsDisclosure } from './SettingsDisclosure';
import { ActionButton } from './ActionTooltip';
import { Switch } from './ui/Switch';
import {desktopLspRuntime,type LanguageServerRuntime,type LspRuntimeTransport} from '../api/languageServerRuntime';

/** 配置启用与实际运行状态分开，未观测内存时显示未测量。 */
interface LanguageServerManagerProps {
  workspacePath:string;servers:LanguageServerConfig[];onChange:(servers:LanguageServerConfig[])=>void|Promise<void>;
  runtime?:LspRuntimeTransport;onMcp?:()=>void;
}
export function LanguageServerManager(props:LanguageServerManagerProps){
  return <ProjectLanguageServers key={props.workspacePath} {...props}/>;
}
function ProjectLanguageServers({workspacePath,servers,onChange,runtime=desktopLspRuntime,onMcp}:LanguageServerManagerProps){
  const [state,setState]=useState<LanguageServerRuntime>();const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [editing,setEditing]=useState('');
  const lifecycle=useRef({generation:0,active:true});
  useEffect(()=>{const scope=lifecycle.current;scope.active=true;return()=>{scope.active=false;scope.generation++;};},[]);
  async function refresh(id?:string){const scope=lifecycle.current;const token=++scope.generation;setBusy(true);setError('');try{const next=await runtime(workspacePath,id);if(scope.active&&scope.generation===token)setState(next);}catch(cause){if(scope.active&&scope.generation===token)setError(String(cause));}finally{if(scope.active&&scope.generation===token)setBusy(false);}}
  async function save(next:LanguageServerConfig[]){setError('');try{await onChange(next);}catch(cause){setError(String(cause));}}
  const update=(server:LanguageServerConfig,patch:Partial<LanguageServerConfig>)=>void save(servers.map(item=>item.id===server.id?{...item,...patch}:item));
  return <SettingsDisclosure className="code-language-servers" label="语言服务器与 MCP" summary={`${servers.length} 项语言服务器配置`} actions={<ActionButton aria-label="刷新语言服务器状态" disabled={!workspacePath||busy} onClick={()=>void refresh()}><RefreshCw size={14}/></ActionButton>}>
    {error&&<p role="alert">{error}</p>}
    {servers.some(server => isAutomaticallyManagedLanguageServer(server) && !server.autoDetected?.available) && <p className="sub">部分自动组件暂不可用，请重新识别本机组件。</p>}
    <p className="sub">仅显示当前宿主托管的连接。已启用配置在查询时启动；未测量内存显示 —，不代表零占用。</p>
    <p className="sub">语义查询沿用原有超时和权限边界；不可用时明确提示，不会把词法结果伪装成语义分析。</p>
    {state?.scope==='execution-process'&&<p className="sub">插件的语言服务器随任务进程运行，空闲查询不能观测另一进程；执行期间请在进程页查看。配置与PC共用。</p>}
    {servers.map(server=>{const live=state?.servers.find(item=>item.id===server.id||item.id===`manual-${server.id}`);return <SettingsDisclosure key={server.id} className="settings-disclosure-nested"
      label={server.name||'未命名语言服务器'} summary={live?.status==='running'?'运行中':live?.status==='crashed'?'已异常退出':live?.status==='stopped'?'已停止':server.enabled?'已启用 · 按需启动':'已停用'}
      open={editing===server.id} onOpenChange={open=>setEditing(open?server.id:'')} actions={<>
        <ActionButton aria-label={`重连 ${server.name}`} hint="关闭当前连接，下次语义查询按最新配置重新启动" disabled={!live||busy} onClick={()=>void refresh(live?.id)}><RefreshCw size={14}/></ActionButton>
        <ActionButton aria-label={`配置 ${server.name}`} onClick={()=>setEditing(editing===server.id?'':server.id)}><Settings2 size={14}/></ActionButton></>}>
      <label>名称<input aria-label="语言服务器名称" value={server.name} onChange={event=>update(server,{name:event.target.value})}/></label>
      <label>文件扩展名<input aria-label="匹配的文件扩展名" value={server.extensions} onChange={event=>update(server,{extensions:event.target.value})}/></label>
      <label>启动程序<input aria-label="语言服务器启动程序" value={server.command} onChange={event=>update(server,{command:event.target.value})}/></label>
      <label>启动参数<input aria-label="语言服务器启动参数" value={server.args} onChange={event=>update(server,{args:event.target.value})}/></label>
      <div className="code-settings-actions"><Switch aria-label={`启用 ${server.name}`} checked={server.enabled} disabled={!server.command.trim()||!server.extensions.trim()} onCheckedChange={enabled=>update(server,{enabled})}/>
        <small>内存：{live?.memoryBytes==null?'—（未测量）':`${Math.round(live.memoryBytes/1048576)} MiB`}</small>
        <ActionButton aria-label={`删除 ${server.name}`} onClick={()=>void save(servers.filter(item=>item.id!==server.id))}><Trash2 size={14}/></ActionButton></div>
    </SettingsDisclosure>;})}
    <div className="code-settings-actions"><button className="btn" type="button" onClick={()=>{const next=newLanguageServer();setEditing(next.id);void save([...servers,next]);}}><Plus size={14}/>添加语言服务器</button>
      {onMcp&&<button className="btn" type="button" onClick={onMcp}>管理 MCP 连接器</button>}</div>
  </SettingsDisclosure>;
}
