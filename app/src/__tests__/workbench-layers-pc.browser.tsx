import { createPortal } from 'react-dom';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import { ModalApproval } from '../components/ModalApproval';
import { TaskChanges } from '../components/TaskChanges';
import '../design.css';
import '../globals.css';

await hydratePersistentKv();
const workspace='D:/fixture/interaction-project';
persistentStorage.setItem('codeghost.sessions',JSON.stringify({work:[{id:'pc-layers',title:'双端工作台验收',model:'fixture-chat',
  time:'',status:'done',badge:['done','完成'],meta:'',chips:[],files:[],workspacePath:workspace,
  messages:[{t:'user',text:'独立合成任务，不访问用户项目'},{t:'agent',text:'# 已完成\n\n完整展示正式结论。',checkpointRunId:'run-one'},
    {t:'text',text:'普通消息没有文件检查点，不显示其他任务的改动。'}]}]}));
persistentStorage.setItem('codeghost.prefs.v1',JSON.stringify({providerId:'openai',model:'fixture-chat',modelSelectionExplicit:true,
  sidebarCollapsed:true,reviewCollapsed:false,themeMode:'dark',defaultWorkspacePath:workspace}));
persistentStorage.setItem('codeghost.provider-config.v1',JSON.stringify({providers:{openai:{enabled:true,models:['fixture-chat'],baseUrl:'https://fixture.invalid/v1'}}}));
persistentStorage.setItem('codeghost.agent-settings.v1',JSON.stringify({customAgents:[{id:'fixture-reviewer',name:'合成审查',description:'独立只读审查',instructions:'只分析代码，不修改文件。',enabled:true,allowedTools:['read_file']},
  {id:'fixture-no-description',name:'无描述审查',description:'',instructions:'只分析代码。',enabled:true,allowedTools:['read_file']}]}));
export function Controller(){
  const set=useAppDispatch(),snapshot=useAppSnapshot();
  const [approval, showApproval] = useState(false);
  const [legacy,setLegacy]=useState<boolean|'docked'>(false);
  useEffect(()=>{set({type:'SET',payload:{sessionId:'pc-layers',workspacePath:workspace}});},[set]);
  useEffect(()=>{Object.assign(window,{__workbenchPC:{set:(payload:object)=>set({type:'SET',payload}),snapshot,showLegacy:setLegacy,showApproval}});},[set,snapshot]);
  if (approval) return createPortal(<ModalApproval pending={{toolName:'exec_command', highRisk:true, summary:'合成验证', detail:'npm test'}}
    onApprove={() => { throw Error('unexpected approval'); }} onReject={() => showApproval(false)} />, document.querySelector('#app[data-theme]')!);
  return legacy ? <div className="legacy-review-fixture" style={{position:'fixed',inset:40,zIndex:999,background:'var(--canvas)',overflow:'auto'}}><TaskChanges key={String(legacy)} docked={legacy==='docked'} verification={{status:'not-run'}} workspacePath={workspace} checkpointRunId="run-one" revision={0} /></div> : null;
}
createRoot(document.getElementById('root') ?? document.getElementById('app')!).render(<AppProvider><Controller/><Shell/></AppProvider>);
