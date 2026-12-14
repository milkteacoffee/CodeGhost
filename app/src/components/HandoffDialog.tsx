import { useEffect, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { handoffDraft, handoffMarkdown, handoffSkill, captureHandoffFiles, type HandoffPackage, compareHandoffFiles } from '../api/handoff';
import { exportSessionMarkdown } from '../api/sessionExport';
import { captureTaskSnapshot } from '../api/taskSafety';
import type { Session } from '../data/types';
import './delivery-center.css';

export function HandoffDialog({session, imported, workspacePath='',onClose,onImport}: {
  session?: Session; imported?: HandoffPackage; workspacePath?:string; onClose:()=>void; onImport?:(pack:HandoffPackage)=>void;
}) {
  const [pack,setPack]=useState(()=>imported??handoffDraft(session!)),[paths,setPaths]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const [checks,setChecks]=useState(''),[comparison,setComparison]=useState<Array<{path:string;status:string}>>([]);
  const panel=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;panel.current?.focus();
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape')onClose();
      if(e.key==='Tab'){
        const items=[...panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,[tabindex="0"]')??[]];
        const first=items[0],last=items.at(-1);
        if(e.shiftKey&&(!panel.current?.contains(document.activeElement)||document.activeElement===first||document.activeElement===panel.current)){e.preventDefault();last?.focus();}
        else if(!e.shiftKey&&(document.activeElement===last||document.activeElement===panel.current)){e.preventDefault();first?.focus();}
      }
    };
    window.addEventListener('keydown',key);return()=>{window.removeEventListener('keydown',key);previous?.focus();};
  },[onClose]);
  const change=(key:'objective'|'rules'|'pending'|'sources',value:string)=>setPack(p=>({...p,[key]:key==='objective'?value:value.split('\n').filter(Boolean)}));
  const exportPack=async(skill=false)=>{
    setBusy(true);setNotice('');
    try {
      const files=await captureHandoffFiles(workspacePath,paths.split('\n').map(x=>x.trim()).filter(Boolean));
      const parsedChecks=checks.trim()?JSON.parse(checks):[];
      const value={...pack,files,checks:parsedChecks};const content=skill?handoffSkill(value):handoffMarkdown(value);
      const target=await save({title:skill?'导出SKILL.md':'导出开放续办包',defaultPath:skill?'SKILL.md':'项目.codeghost-handoff.md',filters:[{name:'Markdown',extensions:['md']}]});
      if(target){await exportSessionMarkdown(target,content);setNotice(skill?'已导出开放Skill；不会自动安装或启用':'续办包已导出；请自行保管');}
    }catch(error){setNotice(error instanceof Error?error.message:'导出失败');}finally{setBusy(false);}
  };
  const compare=async()=>{setBusy(true);try{setComparison(compareHandoffFiles(pack,await captureTaskSnapshot(workspacePath,pack.files.map(f=>f.path))));setNotice('仅核对内容指纹，不恢复旧审批或通过状态');}catch{setNotice('请先选择并授权当前项目；无法核对的文件保持未知');}finally{setBusy(false);}};
  return <div className="handoff-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><div className="handoff-panel" role="dialog" aria-modal="true" aria-labelledby="handoff-title" tabIndex={-1} ref={panel}>
    <header><h2 id="handoff-title">{imported?'审阅开放续办包':'制作开放续办包'}</h2><button className="btn ghost" onClick={onClose}>关闭</button></header>
    <p>只导出下面明确审阅的需求、规则、未完成项与指纹，不收集完整私有会话或源文件正文。检查入口只作说明；导入不会执行、授权项目或继承验证。SKILL.md应放入codeghost-project-handoff目录，由目标工具审阅后启用。</p>
    {imported?<><pre className="handoff-review">{handoffMarkdown(pack)}</pre><button className="btn" disabled={busy||!workspacePath||!pack.files.length} onClick={()=>void compare()}>与当前项目核对指纹</button>
      {comparison.map(file=><p key={file.path}>{file.path} · {{same:'一致（仍需复验）',changed:'内容已变更',unknown:'未知'}[file.status]}</p>)}
      <div className="handoff-actions"><p>导入内容来自外部，先审阅再采用。现有草稿保留；新草稿需要主动发送。</p><button className="btn primary" onClick={()=>onImport?.(pack)}>写入新草稿</button></div></>:<>
      <div className="handoff-fields">
        <label>本次需求<textarea maxLength={8192} value={pack.objective} onChange={e=>change('objective',e.target.value)} /></label>
        <label>需要保留的规则（每行一条）<textarea maxLength={16000} value={pack.rules.join('\n')} onChange={e=>change('rules',e.target.value)} /></label>
        <label>未完成项（每行一条）<textarea maxLength={16000} value={pack.pending.join('\n')} onChange={e=>change('pending',e.target.value)} /></label>
        <label>可核对来源（每行一条）<textarea maxLength={16000} value={pack.sources.join('\n')} onChange={e=>change('sources',e.target.value)} /></label>
        <label>需要附指纹的相对文件（每行一个，最多128个）<textarea value={paths} onChange={e=>setPaths(e.target.value)} placeholder="src/main.ts" /></label>
        <label>检查入口（JSON数组，只记录、不执行）<textarea value={checks} onChange={e=>setChecks(e.target.value)} placeholder={'[{"cmd":"npm","args":["test"]}]'} /></label>
      </div><div className="handoff-actions"><button className="btn" disabled={busy} onClick={()=>void exportPack(true)}>导出 SKILL.md</button><button className="btn primary" disabled={busy} onClick={()=>void exportPack()}>{busy?'处理中…':'导出续办包'}</button></div>
    </>}{notice&&<p role="status">{notice}</p>}
  </div></div>;
}
