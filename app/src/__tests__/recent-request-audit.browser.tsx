import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {UsageRequestAudit} from '../components/UsageRequestAudit';
import {appendUsage,parseUsageLedger} from '../api/usageLedger';
import {createCacheObservationTracker} from '../api/cacheTelemetry';
import {DEFAULT_APPEARANCE,resolveAppearance} from '../api/appearance';
import type {RequestObservation} from '../api/requestObservation';
import '../design.css';
import '../globals.css';
const now=Date.parse('2026-12-11T12:00:00Z'),pricing={inputPerMillion:2,outputPerMillion:6,currency:'CNY' as const};
let original=parseUsageLedger(null);
for(const [index,outcome] of ['success','failure','cancelled'].entries()){
  const tracker=createCacheObservationTracker('openai');
  if(index===0)tracker.read({prompt_tokens:100,cached_tokens:90});
  const event:RequestObservation={providerId:'fixture',model:'synthetic-model',probe:false,outcome:outcome as RequestObservation['outcome'],durationMs:1,
    ...(index===0?{usage:{inputTokens:100,outputTokens:1},requestId:'budget-fixture',requestDay:'2026-12-11'}:{}),
    audit:{selectedProviderId:'fixture',selectedModel:'synthetic-model',providerId:'fixture',model:'synthetic-model',routeReason:'selected',outcome:outcome as RequestObservation['outcome'],retryAttempt:0,
      attemptId:'audit-fixture-'+index,cache:tracker.snapshot()}};
  original=appendUsage(original,event,'chat','synthetic-session',pricing,now);
}
export function RecentRequestAuditFixture(){
  const [ledger,setLedger]=useState(original);
  useEffect(()=>{Object.assign(window,{__requestAuditFixture:{
    restore:()=>setLedger(original),corrupt:()=>setLedger({...original,requestAuditHistory:'synthetic damaged history'}),
    filter:()=>setLedger({...original,entries:[]}),omitted:()=>setLedger({...original,requestAuditHistory:{...(original.requestAuditHistory as object),omitted:42}}),
    theme:(theme:'dark'|'light')=>{const app=document.getElementById('app')!;app.dataset.theme=theme;
      for(const [key,value] of Object.entries(resolveAppearance({...DEFAULT_APPEARANCE,themeMode:theme},true)))app.style.setProperty(key,value);},
  }});},[]);
  return <main className="settings-workspace modal-settings cg-settings-system" style={{display:'block',width:'100%',padding:16,overflow:'auto',height:'100vh'}}>
    <UsageRequestAudit ledger={ledger} days={7} now={now}/></main>;
}
createRoot(document.getElementById('app')!).render(<RecentRequestAuditFixture/>);
