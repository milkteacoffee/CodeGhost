import {createRoot} from 'react-dom/client';
import {GeminiCacheManager} from '../components/GeminiCacheManager';
import {saveGenerationEndpoints} from '../api/generation/registry';
import type {GenerationEndpoint} from '../api/generation/types';
import '../design.css';
import '../globals.css';
const disk=new Map<string,string>();
Object.assign(window,{__CODEGHOST_TEST__:true,__TAURI_INTERNALS__:{invoke:async(command:string,args:Record<string,unknown>={})=>{
  const key=String(args.key??'');
  if(command==='get_api_key')return 'synthetic-browser-key';
  if(command==='persistent_kv_get')return disk.get(key)??null;
  if(command==='persistent_kv_list')return [...disk].map(([key,value])=>({key,value}));
  if(command==='persistent_kv_set'){disk.set(key,String(args.value));return;}
  if(command==='persistent_kv_compare_exchange'){
    const currentValue=disk.get(key)??null;if(currentValue!==args.expected)return {swapped:false,currentValue};
    if(args.value===null)disk.delete(key);else disk.set(key,String(args.value));return {swapped:true,currentValue:args.value};
  }
  throw new Error('unexpected synthetic IPC '+command);
}}});
const endpoint:GenerationEndpoint={id:'fixture-google-browser',providerId:'synthetic-google',label:'synthetic',kind:'image',shape:'gemini-content-image',
  baseUrl:'https://generativelanguage.googleapis.com/v1beta',models:['gemini-2.5-flash-image'],enabled:true,verified:false};
saveGenerationEndpoints([endpoint]);
Object.assign(window,{__geminiCacheFixture:{stored:()=>Object.fromEntries(disk)}});
createRoot(document.getElementById('app')!).render(<main className="settings-workspace modal-settings cg-settings-system" style={{padding:20,maxWidth:800,height:'100vh',overflow:'auto'}}>
  <GeminiCacheManager endpoint={endpoint} model={endpoint.models[0]}/></main>);
