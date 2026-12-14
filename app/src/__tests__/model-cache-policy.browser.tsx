import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ModelCachePolicyEditor} from '../components/ModelCachePolicyEditor';
import {DEFAULT_APPEARANCE,resolveAppearance} from '../api/appearance';
import type {CachePricing,CacheRoute,ModelCachePolicy} from '../api/modelCachePolicy';
import {persistentStorage} from '../api/persistentKv';
import {USAGE_LEDGER_KEY} from '../api/usageLedger';
import '../design.css';
import '../globals.css';
import '../components/model-settings-drawer.css';
const initial:CacheRoute={providerId:'fixture',apiModel:'gpt-5.6',protocol:'responses',endpoint:'https://api.openai.com/v1/responses'};
export function Fixture(){
  const [route,setRoute]=useState(initial),[pricing,setPricing]=useState<CachePricing>({}),[policy,setPolicy]=useState<ModelCachePolicy>();
  useEffect(()=>{Object.assign(window,{__cachePolicyFixture:{
    route:(next:CacheRoute)=>setRoute(next),prices:(next:CachePricing)=>setPricing(next),
    corruptLedger:()=>persistentStorage.setItem(USAGE_LEDGER_KEY,'synthetic-corrupt-ledger'),
    snapshot:()=>({route,pricing,policy}),
    theme:(theme:'dark'|'light')=>{const app=document.getElementById('app')!;app.dataset.theme=theme;
      for(const [key,value] of Object.entries(resolveAppearance({...DEFAULT_APPEARANCE,themeMode:theme},true)))app.style.setProperty(key,value);},
  }});},[route,pricing,policy]);
  return <main className="settings-workspace modal-settings cg-settings-system" style={{display:'block',maxWidth:660,width:'100%',padding:20,overflow:'auto',height:'100vh'}}>
    <div className="model-settings-drawer"><ModelCachePolicyEditor route={route} pricing={pricing} value={policy} onChange={setPolicy}/></div></main>;
}
createRoot(document.getElementById('app')!).render(<Fixture/>);
