import { useEffect, useSyncExternalStore } from 'react';
import { externalAgentUsage, externalUsageRuns, loadExternalUsageHistory } from '../api/externalAgentUsage';
import type { ExternalAgentKind, ExternalAgentRun } from '../api/externalAgents';

function Usage({value}:{value:NonNullable<ReturnType<typeof externalAgentUsage>>}) {
  return <p className="usage-note">{value.kind} · CLI报告输入 {value.inputTokens.toLocaleString('zh-CN')} Token，缓存读取 {value.readTokens?.toLocaleString('zh-CN')??'未知'} Token
    {value.readTokens!==undefined&&value.inputTokens>0?`（${(value.readTokens/value.inputTokens*100).toFixed(1)}%）`:''}
    · {value.samples} 条结构化终止回执{value.scope==='native-stdout'?' · 原生输出流':' · 尾部输出'}
    {value.partial?' · 观察不完整，不能视为完整运行':''}{value.scope==='native-stdout'?(value.persisted?' · 已保存计数':' · 计数尚未确认保存'):''}
    {!!value.invalidEvents&&` · ${value.invalidEvents}条无效事件`}{!!value.omittedLines&&` · ${value.omittedLines}行被省略`}{value.streamLimited?' · 已达到流观察上限':''}</p>;
}
export function ExternalRunCacheObservation({kind,run}:{kind:ExternalAgentKind;run:ExternalAgentRun}) {
  const value=externalAgentUsage(kind,run);
  return <><p className="usage-note">CLI报告用量：{value?'已读取结构化输出':'未知；未找到已核结构化用量字段'}。此为执行器报告，未核实际账单。</p>{value&&<Usage value={value}/>}</>;
}
export function ExternalCacheObservations() {
  const snapshot=useSyncExternalStore(externalUsageRuns.subscribe,externalUsageRuns.getSnapshot,externalUsageRuns.getSnapshot);
  useEffect(()=>{void loadExternalUsageHistory();},[]);
  return <details><summary>官方CLI缓存观测 · {snapshot.runs.length} 次运行</summary>
    <p className="usage-note">最近32次CLI观察；新原生宿主保存结构化计数，界面尾部输出截断不会丢弃此前已收回执。
      崩溃、未收EOF、无效事件或观察限额仍标记不完整；旧宿主只观察保留的输出。
      默认模型、实际后端与订阅账单未核，不混入API请求命中率或费用，未回传不按零。</p>
    {snapshot.historyStatus==='error'&&<p role="status" className="usage-note">原生CLI观察历史不可读取；原记录保留，当前内存观察仍可查看。</p>}
    <button type="button" className="btn" onClick={()=>void loadExternalUsageHistory()}>重新读取已保存计数</button>
    {snapshot.runs.map(row=><Usage key={row.runId} value={row.observation}/>)}
    {!snapshot.runs.length&&<p className="usage-note">尚无可读取的结构化回执。</p>}
    {snapshot.omitted>0&&<p className="usage-note">较早 {snapshot.omitted} 次运行已移出当前统计。</p>}
    {snapshot.unreported>0&&<p className="usage-note">另 {snapshot.unreported} 次已记录运行未收到有效用量；输入与缓存量均保持未知。</p>}
  </details>;
}
