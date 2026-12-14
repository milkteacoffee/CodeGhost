import { useSyncExternalStore } from 'react';
import { cacheRunSummary, toolCacheRuns } from '../api/toolCacheRuns';

/** 复用既有本地计数，不把字符或执行命中折算为付费Token。 */
export function LocalCacheObservations() {
  const snapshot = useSyncExternalStore(toolCacheRuns.subscribe, toolCacheRuns.getSnapshot, toolCacheRuns.getSnapshot);
  const total = cacheRunSummary(snapshot);
  const number = (value:number) => value.toLocaleString('zh-CN');
  return <details><summary>本地工具复用 · {number(total.runs)} 次工具运行</summary>
    <p>执行命中 {number(total.hits)} 次 · 回灌引用 {number(total.references)} 次 · 避免重复回灌 {number(total.avoidedChars)} 个 UTF-16 字符</p>
    <p className="usage-note">Git与索引避免执行 {number(total.executionHits)} 次；实时只读查询 {number(total.freshChecks)} 次，其中正文相同 {number(total.freshMatches)} 次。</p>
    <p className="usage-note">当前进程最近32次工具运行，不受上方账本日期或模型筛选影响；重启清空。
      字符量未折算为Token或费用节省，身份探针仍有开销，本地复用不计入供应商缓存读取率。</p>
    {snapshot.omittedRuns>0&&<p className="usage-note">较早 {number(snapshot.omittedRuns)} 次工具运行已移出本地统计。</p>}
  </details>;
}
