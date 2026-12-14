import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import '../design.css';
import '../globals.css';

await hydratePersistentKv();
const workspace='D:/fixture/interaction-project';
persistentStorage.setItem('codeghost.sessions',JSON.stringify({work:[{id:'pc-console',title:'代码智能验收',model:'fixture-chat',
  time:'',status:'done',badge:['done','完成'],meta:'',chips:[],files:[],workspacePath:workspace,
  messages:[{t:'user',text:'隔离界面测试，不调用模型'},{t:'agent',text:'保留完整结论。'}]}]}));
persistentStorage.setItem('codeghost.prefs.v1',JSON.stringify({providerId:'openai',model:'fixture-chat',modelSelectionExplicit:true,
  sidebarCollapsed:true,reviewCollapsed:true,themeMode:'dark',defaultWorkspacePath:workspace}));
persistentStorage.setItem('codeghost.provider-config.v1',JSON.stringify({providers:{openai:{enabled:true,models:['fixture-chat'],baseUrl:'https://fixture.invalid/v1'}}}));
export function Controller(){
  const set=useAppDispatch(),snapshot=useAppSnapshot();
  useEffect(()=>{set({type:'SET',payload:{sessionId:'pc-console',workspacePath:workspace}});},[set]);
  useEffect(()=>{Object.assign(window,{__pcCodeConsole:{set:(payload:object)=>set({type:'SET',payload}),snapshot}});},[set,snapshot]);
  return null;
}
createRoot(document.getElementById('app')!).render(<AppProvider><Controller/><Shell/></AppProvider>);
