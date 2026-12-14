import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ContextPopover} from '../components/ContextPopover';
import {measureContextUsage,sessionContextUsage} from '../api/contextUsage';
import type {ToolWireProtocol} from '../api/modelToolWire';
import {DEFAULT_APPEARANCE,resolveAppearance} from '../api/appearance';
import '../design.css';
import '../globals.css';
import '../components/context-meter.css';
const tools=[{name:'read_fixture',description:'合成文件读取',inputSchema:{type:'object',properties:{path:{type:'string'}}}},
  {name:'mcp_fixture',description:'合成MCP工具',inputSchema:{type:'object',properties:{query:{type:'string'}}}}];
export function ToolWireFixture(){
  const [protocol,setProtocol]=useState<ToolWireProtocol>('openai'),[known,setKnown]=useState(true);
  const snapshot=known?measureContextUsage([{role:'user',content:'合成任务'}],tools,{providerId:'fixture',model:'synthetic',protocol})
    :sessionContextUsage(undefined,{messages:[{t:'user',text:'合成任务'}]})!;
  useEffect(()=>{Object.assign(window,{__toolWireFixture:{protocol:(value:ToolWireProtocol)=>{setKnown(true);setProtocol(value);},unknown:()=>setKnown(false),snapshot:()=>snapshot,
    theme:(theme:'dark'|'light')=>{const app=document.getElementById('app')!;app.dataset.theme=theme;
      for(const [key,value] of Object.entries(resolveAppearance({...DEFAULT_APPEARANCE,themeMode:theme},true)))app.style.setProperty(key,value);},
  }});},[snapshot]);
  return <main style={{padding:24}}><aside className="context-popover" style={{position:'relative',inset:'auto',maxHeight:'none'}} aria-label="合成上下文面板">
    <ContextPopover snapshot={snapshot} total={snapshot.estimatedTotal} limit={32000} showCompact={false}/></aside></main>;
}
createRoot(document.getElementById('app')!).render(<ToolWireFixture/>);
