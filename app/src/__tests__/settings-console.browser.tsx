import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { SettingsWorkspaceFrame } from '../components/SettingsWorkspaceFrame';
import { UsageOverview } from '../components/UsageOverview';
import { ProjectsSettings } from '../components/ProjectsSettings';
import { AppearanceSettings } from '../components/AppearanceSettings';
import { projectOverview } from '../api/projectOverview';
import { DEFAULT_APPEARANCE, type AppearancePreferences } from '../api/appearance';
import { persistentStorage } from '../api/persistentKv';
import type { SettingsTab } from '../api/settingsViewPrefs';
import type { UsageLedger } from '../api/usageLedger';
import '../design.css';

const now = Date.now();
const ledger: UsageLedger = { expiredRequests: 2, omittedRequests: 1, entries: Array.from({ length: 60 }, (_, index) => {
  const day = new Date(now); day.setDate(day.getDate() - index); const stamp = `${day.getFullYear()}-${String(day.getMonth()+1).padStart(2,'0')}-${String(day.getDate()).padStart(2,'0')}`;
  return { day: stamp, purpose:'development',providerId:'fixture',model:index%2?'model-fast':'model-reasoning',sessionIds:[],
    requests:10+index,failures:0,cancelledRequests:0,inputTokens:1000*(index+1),outputTokens:500*(index+1),cost:index/100,unpricedRequests:index===0?10:0,estimatedRequests:0 };
}) };
persistentStorage.setItem('codeghost.usage-ledger.v1', JSON.stringify(ledger));
const projects = projectOverview([
  { id:'first',workspaceKind:'project',workspacePath:'D:/Projects/Demo',updatedAt:'2026-12-06T09:00:00Z' },
  { id:'second',workspaceKind:'project',workspacePath:'D:/Projects/Demo',updatedAt:'2026-12-05T09:00:00Z' },
  { id:'third',workspaceKind:'project',workspacePath:'D:/Projects/长项目名称用于测试截断和悬浮说明',updatedAt:'2026-12-04T09:00:00Z' },
],['D:/Projects/Demo','D:/Projects/Recent']);
export function Preview() {
  const [tab,setTab]=useState<SettingsTab>('usage');
  const [theme,setTheme]=useState('dark');
  const [appearance,setAppearance]=useState<AppearancePreferences>({themeMode:'dark',themeColor:'',accentColor:'#3b82f6',appearance:DEFAULT_APPEARANCE});
  return <div id="app" data-theme={theme} style={{height:'100vh'}}>
    <button className="settings-preview-theme" aria-label="切换测试主题" onClick={()=>setTheme(value=>value==='dark'?'light':'dark')}>主题</button>
    <SettingsWorkspaceFrame selected={tab} onSelect={setTab} onBack={()=>setTab('usage')}>
      {tab==='usage'?<UsageOverview/>:tab==='projects'?<ProjectsSettings rows={projects}/>:tab==='appearance'?<AppearanceSettings value={appearance} onChange={patch=>setAppearance(current=>({...current,...patch,appearance:{...current.appearance,...patch.appearance}}))}/>:<p>此入口由完整工作台集成；专项页面不加载其他模块。</p>}
    </SettingsWorkspaceFrame>
  </div>;
}
const root=document.createElement('div');document.body.append(root);createRoot(root).render(<Preview/>);
