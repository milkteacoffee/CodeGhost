import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IconSprite } from '../components/Icons';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import { AssistantContent } from '../components/AssistantContent';
import { UsageBudgetSettings } from '../components/UsageBudgetSettings';
import { LocalComponentSettings } from '../components/LocalComponentSettings';
import { AIMessage } from '../components/MessageList';
import { hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import { assistantPresentation } from '../lib/assistantPresentation';
import type { RunActivity } from '../api/agentActivity';
import '../design.css';
await hydratePersistentKv();
persistentStorage.setItem('codeghost.usage-ledger.v1',JSON.stringify({expiredRequests:0,omittedRequests:0,entries:[{
  day:new Date().toLocaleDateString('en-CA'),purpose:'development',providerId:'fixture',model:'fixture',sessionIds:[],requests:3,failures:0,cancelledRequests:0,
  inputTokens:100,outputTokens:20,cost:0,unpricedRequests:3,estimatedRequests:0,
}]}));
const initial:RunActivity={runId:1,workspacePath:'D:/fixture/project',ended:false,phase:'thinking',detail:'正在分析与处理',startedAt:Date.now()-2000,updatedAt:Date.now(),
  completedTools:1,failedTools:0,blockedTools:0,omittedEntries:0,entries:[{id:1,kind:'tool',phase:'reading',tool:'read_file',label:'读取文件',file:'src/main.ts',status:'completed',startedAt:1,finishedAt:2,summary:'读取完成'},
    {id:2,kind:'tool',phase:'running',tool:'exec_command',label:'运行命令',status:'running',startedAt:Date.now()-300,commandEvidence:{command:'node --test',cwd:'D:/fixture/project',sandboxed:false}}]};
export function Preview(){
  const [tab,setTab]=useState('process'),[theme,setTheme]=useState('dark'),[activity,setActivity]=useState(initial);
  const [thinking,setThinking]=useState('同一份思考摘要'),[reply,setReply]=useState('<think>同一份思考摘要</think>\n\n# 完整结论\n\n```ts\nconst ghost = "AI";\n```\n\n结论完整展示。');
  Object.assign(window,{__processDisclosure:{setTab,setActivity,setThinking,setReply,snapshot:()=>activity,
    setBudget:(value:unknown)=>{persistentStorage.setItem('codeghost.usage-budget.v1',JSON.stringify(value));setTab('budget');}}});
  const content=assistantPresentation(reply,thinking,!activity.ended);
  return <div id="app" data-theme={theme} style={{height:'100vh',overflow:'auto'}}><IconSprite/>
    <nav className="process-preview-nav">{['process','budget','components'].map(value=><button key={value} onClick={()=>setTab(value)}>{value}</button>)}
      <button aria-label="切换测试主题" onClick={()=>{setTheme(value=>value==='dark'?'light':'dark');document.documentElement.dataset.theme=theme==='dark'?'light':'dark';}}>主题</button></nav>
    <main className="process-preview-main" style={{width:'100%',minWidth:0,boxSizing:'border-box',maxWidth:960,margin:'24px auto',padding:16}}>
      {tab==='budget'?<UsageBudgetSettings/>:tab==='components'?<LocalComponentSettings workspacePath="D:/fixture/project"/>:<AIMessage live={!activity.ended}>
        <DevelopmentActivity activity={activity} embedded thinking={content.thinking} thinkingLive={!activity.ended}/>
        <AssistantContent text={reply} live={!activity.ended} hideThinking/>
      </AIMessage>}
    </main></div>;
}
const root=document.createElement('div');document.body.append(root);createRoot(root).render(<Preview/>);
