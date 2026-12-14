import { createRoot } from 'react-dom/client';
import { CodeIntelligenceSettings } from '../components/CodeIntelligenceSettings';
import type { ContextPolicy, CodeWorkspaceReport } from '../api/codeWorkspace';
import '../design.css';
import '../globals.css';
import { DEFAULT_APPEARANCE, resolveAppearance } from '../api/appearance';

const root='D:/synthetic-encoding-project';
const controls={requests:[] as Array<Record<string,unknown>>,failSave:false,
  applyTheme(theme:'dark'|'light'){
    const app=document.getElementById('app')!;
    for(const [key,value] of Object.entries(resolveAppearance({...DEFAULT_APPEARANCE,themeMode:theme},true)))app.style.setProperty(key,value);
    app.dataset.theme=theme;
  },
  policy:{algorithm:'keyword',deduplicate:true,threshold:0,ignoreRules:'node_modules/'} as ContextPolicy};
Object.assign(window,{__encodingSettings:controls});
let revision='a'.repeat(64),sequence=1;
async function transport(workspace:string,payload:Record<string,unknown>):Promise<CodeWorkspaceReport>{
  if(workspace!==root)throw new Error('合成工程绑定不一致');
  controls.requests.push(structuredClone(payload));
  if(payload.command==='savePolicy'){
    if(controls.failSave)throw new Error('合成保存失败，原策略未变');
    if(payload.revision!==revision)throw new Error('合成策略修订已变化');
    controls.policy=structuredClone(payload.policy as ContextPolicy);
    revision=(++sequence).toString(16).padStart(64,'0');
  }else if(payload.command!=='status')throw new Error('此夹具拒绝扫描、文件写入或其他操作');
  return {workspacePath:root,index:{workspace_path:root,files:2,symbols:3,lines:8,changed_files:0,last_updated_ms:1700000000000,languages:[],warnings:[]},
    policy:structuredClone(controls.policy),policyRevision:revision,frameworks:[],vectorAvailable:false,networkRequests:0};
}
const app=document.getElementById('app')!;
controls.applyTheme('dark');
Object.assign(app.style,{display:'block',minHeight:'100vh',padding:'24px',maxWidth:'1000px',margin:'0 auto'});
createRoot(app).render(<main className="settings-workspace modal-settings cg-settings-system"
  style={{display:'block',width:'100%',height:'100vh',padding:12,overflow:'auto'}}>
  <CodeIntelligenceSettings workspacePath={root} transport={transport}/>
</main>);
