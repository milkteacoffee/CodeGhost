import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Search, Trash2 } from 'lucide-react';
import { codeWorkspace, assertCodeWorkspace, languageDistribution, symbolQueryCacheSummary, type CodeWorkspaceReport, type CodeWorkspaceTransport, type ContextPolicy } from '../api/codeWorkspace';
import { SettingsDisclosure } from './SettingsDisclosure';
import { SettingRow } from './SettingRow';
import { BoundedSelect } from './BoundedSelect';
import { Switch } from './ui/Switch';
import { ActionButton } from './ActionTooltip';
import { sessionWorkspaceKey } from '../api/sessionWorkspace';
import './code-intelligence-settings.css';

export function CodeLanguageOverview({ report }: { report: CodeWorkspaceReport }) {
  const languages=languageDistribution(report.index);
  const segments=[];let offset=0;
  for(const item of languages){segments.push({...item,x:offset});offset+=item.ratio*100;}
  return <div className="code-overview">
    {languages.length ? <><svg role="img" aria-label="已索引文件的语言占比" viewBox="0 0 100 8" preserveAspectRatio="none" className="code-language-chart">
      {segments.map(item=><rect key={item.language} x={item.x} y="0" width={item.ratio*100} height="8" fill={item.color}><title>{`${item.language} ${Math.round(item.ratio*100)}%`}</title></rect>)}
    </svg><ul className="code-language-legend">{languages.map(item=><li key={item.language}><i style={{background:item.color}} aria-hidden="true"/>
      <span>{item.language}</span><small>{Math.round(item.ratio*100)}% · {item.files.toLocaleString()} 文件</small></li>)}</ul>
    <p className="sub">按已索引文件数统计，不含被忽略或未完成扫描的文件。</p></>:<p className="sub">尚无语言统计，重建索引后显示实际分布。</p>}
    <div className="code-frameworks" aria-label="项目清单中的框架">{report.frameworks.length?report.frameworks.map(name=><span key={name}>{name}</span>):<small>未从支持的清单中识别到框架</small>}</div>
    <p className="sub">框架来自项目依赖声明，未运行项目或安装依赖；语言体检不代表测试通过。</p>
  </div>;
}

/** 页面只管理显式动作，迟到回执不能覆盖切换后的项目或用户草稿。 */
export function CodeIntelligenceSettings({ workspacePath, transport=codeWorkspace }: {
  workspacePath: string; transport?: CodeWorkspaceTransport;
}) {
  return <CodeIntelligenceWorkspace key={workspacePath} workspacePath={workspacePath} transport={transport}/>;
}

function CodeIntelligenceWorkspace({workspacePath,transport}:{workspacePath:string;transport:CodeWorkspaceTransport}){
  const [report,setReport]=useState<CodeWorkspaceReport>();
  const [policy,setPolicy]=useState<ContextPolicy>();
  const [busy,setBusy]=useState('');const [error,setError]=useState('');const [query,setQuery]=useState('');
  const lifecycle=useRef({generation:0,running:false,active:true});
  const perform=useCallback(async(command:string,extra:Record<string,unknown>={})=>{
    const scope=lifecycle.current;
    if(!workspacePath||scope.running||!scope.active)return;
    const token=++scope.generation;scope.running=true;setBusy(command);setError('');
    try { const result=assertCodeWorkspace(await transport(workspacePath,{command,...extra}),workspacePath);
      if(scope.active&&scope.generation===token){setReport(result);if(command!=='preview')setPolicy(result.policy);} }
    catch(cause){if(scope.active&&scope.generation===token)setError(cause instanceof Error?cause.message:String(cause));}
    finally {if(scope.active&&scope.generation===token){scope.running=false;setBusy('');}}
  },[workspacePath,transport]);
  useEffect(()=>{const scope=lifecycle.current;scope.active=true;
    queueMicrotask(()=>{if(scope.active&&workspacePath)void perform('status');});
    return()=>{scope.active=false;scope.running=false;scope.generation++;};},[workspacePath,perform]);
  const current=report&&sessionWorkspaceKey(report.workspacePath)===sessionWorkspaceKey(workspacePath)?report:undefined;
  const cacheSummary=symbolQueryCacheSummary(current?.index);
  const dirty=Boolean(policy&&current&&JSON.stringify(policy)!==JSON.stringify(current.policy));
  const update=(patch:Partial<ContextPolicy>)=>setPolicy(previous=>previous?{...previous,...patch}:previous);
  const ready=Boolean(current&&current.index.last_updated_ms>0);
  const refresh=<ActionButton aria-label="刷新代码智能状态" disabled={Boolean(busy)||!workspacePath} onClick={()=>void perform('status')}><RefreshCw size={14} className={busy==='status'?'ide-spinner':''}/></ActionButton>;
  return <div className="code-intelligence-settings" aria-label="代码智能控制台">
    {!workspacePath&&<p className="sub">先选择项目文件夹，再管理该项目的索引与检索规则。</p>}
    {error&&<p role="alert" className="code-intelligence-error">{error}</p>}
    {busy&&<p role="status" className="sub">{busy==='rebuild'?'正在构建本地索引…':busy==='savePolicy'?'正在保存策略并清理旧索引…':'正在读取本地状态…'}</p>}
    <SettingsDisclosure label="代码库索引" summary={ready?'已有索引':'尚未就绪'} actions={refresh}>
      <div className="code-index-heading"><span className={'code-index-badge'+(ready?' is-ready':'')}>{ready?'可检索 · 按需同步':'待构建'}</span>
        <small>{current?.index.last_updated_ms?new Date(current.index.last_updated_ms).toLocaleString():'尚无更新时间'}</small></div>
      <div className="code-index-metrics">{[['已索引文件',current?.index.files],['代码与文本行',current?.index.lines],['提取符号',current?.index.symbols]].map(([label,value])=><div key={String(label)}><small>{label}</small><strong>{typeof value==='number'?value.toLocaleString():'—'}</strong></div>)}</div>
      <div className="code-query-cache-metric" aria-label="符号查询缓存统计"><span>当前运行的符号查询缓存</span>
        <strong>{cacheSummary?`${Math.round(cacheSummary.hitRate*100)}%`:'—'}</strong>
        <small>{cacheSummary?`${cacheSummary.hits} 命中 · ${cacheSummary.misses} 未命中`:'重复查询后开始统计'}</small></div>
      <p className="sub">该指标只统计本次应用运行中的精确符号查询缓存，不代表语义或向量检索命中率。</p>
      <div className="code-settings-actions"><button type="button" className="btn primary" disabled={!workspacePath||Boolean(busy)||dirty} onClick={()=>void perform('rebuild')}><RefreshCw size={14}/>重建索引</button>
        <button type="button" className="btn" disabled={!current||Boolean(busy)||dirty} onClick={()=>void perform('clear')}><Trash2 size={14}/>清理索引</button></div>
      <p className="sub">仅管理本项目的派生索引，不修改源码；检索时检查变化。{current?.index.skipped_files?`已跳过 ${current.index.skipped_files} 项，统计不包含被忽略文件。`:''}</p>
      {!!current?.index.warnings?.length&&<SettingsDisclosure label="索引范围与限制"><ul>{current.index.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul></SettingsDisclosure>}
    </SettingsDisclosure>
    <SettingsDisclosure label="代码库体检" summary={current?.index.languages?.map(item=>item.language).slice(0,3).join(' · ')||'语言与框架'}>
      {current?<CodeLanguageOverview report={current}/>:<p className="sub">读取当前项目后显示语言和框架。</p>}
    </SettingsDisclosure>
    <SettingsDisclosure label="上下文引擎策略" summary={policy?.algorithm==='syntax'?'语法符号':'全文关键词'}>
      <SettingRow title="检索算法"><BoundedSelect aria-label="检索算法" disabled={!policy||Boolean(busy)} value={policy?.algorithm??'keyword'} onChange={event=>update({algorithm:event.target.value as ContextPolicy['algorithm']})}>
        <option value="keyword">全文关键词（本地索引）</option><option value="syntax">语法符号（AST / 启发式）</option><option value="vector" disabled>向量 + 关键词 · 引擎未配置</option>
      </BoundedSelect></SettingRow>
      <p className="sub">向量混合检索引擎未配置；当前使用本地全文或语法符号检索，不额外调用模型。</p>
      <SettingRow title="智能上下文去重" description="剔除同一文件和行范围的重复检索片段"><Switch aria-label="智能上下文去重" checked={policy?.deduplicate??true} disabled={!policy||Boolean(busy)} onCheckedChange={deduplicate=>update({deduplicate})}/></SettingRow>
      <SettingRow title="相关度阈值" description="相对本次最高检索分，不代表正确率"><label className="code-threshold"><input type="range" min="0" max="1" step="0.05" aria-label="相关度阈值" value={policy?.threshold??0} disabled={!policy||Boolean(busy)} onChange={event=>update({threshold:Number(event.target.value)})}/><output>{Math.round((policy?.threshold??0)*100)}%</output></label></SettingRow>
      <form className="code-search-preview" onSubmit={event=>{event.preventDefault();void perform('preview',{query});}}><input aria-label="测试代码检索" placeholder="输入符号或关键词，查看实际检索片段" value={query} maxLength={512} onChange={event=>setQuery(event.target.value)}/><ActionButton type="submit" aria-label="测试检索" disabled={!current||Boolean(busy)||dirty||!query.trim()}><Search size={14}/></ActionButton></form>
      {current?.results&&<div aria-label="代码检索预览">{current.results.items.length?current.results.items.map((item,index)=><details key={index}><summary>{item.relative_path}:{item.line}</summary><pre>{item.snippet}</pre></details>):<p>没有符合当前策略的片段。</p>}<p className="sub">{current.results.note}</p></div>}
    </SettingsDisclosure>
    <SettingsDisclosure label="上下文忽略规则" summary="项目级 · 本地保存">
      <SettingRow title="旧编码源码" description="UTF-8及BOM优先；为其余源码选择明确的解码规则，不转换现有文件">
        <BoundedSelect aria-label="旧编码源码" value={policy?.sourceEncoding??'auto'} disabled={!policy||Boolean(busy)} onChange={event=>update({sourceEncoding:event.target.value==='auto'?undefined:event.target.value})}>
          <option value="auto">自动识别 · 推测会标记</option>
          {['gb18030','GBK','Big5','Shift_JIS','windows-1252','UTF-16LE','UTF-16BE','UTF-8'].map(encoding=><option key={encoding} value={encoding}>{encoding}</option>)}
        </BoundedSelect>
      </SettingRow>
      <textarea className="code-ignore-editor" aria-label="上下文忽略规则" rows={7} spellCheck={false} value={policy?.ignoreRules??''} disabled={!policy||Boolean(busy)} onChange={event=>update({ignoreRules:event.target.value})}/>
      <p className="sub">按 gitignore 排除模式逐行填写，不支持 ! 重新包含。默认敏感文件、依赖与构建目录不能解除排除；规则仅用于自动索引和代码检索，手动附件及终端仍遵守各自权限。</p>
      <p className="sub">策略保存在项目 .codeghost/context.json。修改后会清理旧索引，下次检索重新构建；不调用模型或创建向量库。</p>
    </SettingsDisclosure>
    {dirty&&<div className="code-settings-actions" role="status"><span className="sub">检索策略有未保存的修改</span><button type="button" className="btn primary" disabled={Boolean(busy)} onClick={()=>void perform('savePolicy',{policy,revision:current?.policyRevision})}>保存项目策略</button></div>}
  </div>;
}
