import { CacheObservations } from './CacheObservations';
import { recentRequestAuditView } from '../api/recentRequestAudits';
import { useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import type { UsageLedger } from '../api/usageLedger';
import { exportSessionMarkdown } from '../api/sessionExport';
import './delivery-center.css';
import { SettingsDisclosure } from './SettingsDisclosure';

export function UsageRequestAudit({ ledger, days=7, now }: { ledger: UsageLedger; days?:number; now?:number }) {
  const [openedAt]=useState(()=>Date.now());
  const [limit,setLimit]=useState(10), [notice,setNotice]=useState('');
  const today=Date.parse(new Date(now??openedAt).toISOString().slice(0,10)+'T00:00:00Z');
  const auditView=recentRequestAuditView(ledger.requestAuditHistory,ledger.budgetReceipts??[]);
  const receipts=auditView.receipts.filter(row=>row.audit && today-Date.parse(row.day+'T00:00:00Z')>=0 && today-Date.parse(row.day+'T00:00:00Z')<days*86400000
    && ledger.entries.some(entry=>entry.day===row.day&&entry.providerId===row.audit?.providerId&&entry.model===row.audit.model&&entry.sessionIds[0]===row.audit.sessionId));
  const exportAudit=async()=>{
    try {
      const path=await save({title:'导出请求对账明细',defaultPath:'CodeGhost-请求对账.md',filters:[{name:'Markdown',extensions:['md']}]});
      if(!path)return;
      await exportSessionMarkdown(path,'# CodeGhost 请求对账\n\n仅最近512条详情；无提示词、Key或响应正文。模型名称、供应商回执ID与本机任务ID可能用于关联，请妥善保管。估算不等于账单，未知金额不按零。\n\n```json\n'+JSON.stringify(receipts,null,2)+'\n```\n');
      setNotice('已导出最近请求回执');
    }catch{setNotice('导出失败，请检查目标位置');}
  };
  return <SettingsDisclosure className="usage-request-audit" icon="i-doc" label={`请求对账 · ${receipts.length} 条详情`}>
    <p className="usage-note">最近512条审计详情，较早费用与去重回执继续保留。请求链为任务 → 尝试 → 请求 → 供应商回执；未返回的字段保持未知。供应商报告模型不是身份认证。</p>
    {auditView.unavailable&&<p role="status" className="usage-note">请求观察历史不可用，原数据已保留；当前仅显示仍可读取的预算审计，不代表完整历史。聚合费用未清空。</p>}
    {auditView.omitted>0&&<p className="usage-note">观察窗口因512条或1MiB容量已省略 {auditView.omitted} 条详情；较早财务费用和去重回执继续保留，无法据此补算完整命中率。</p>}
    <CacheObservations receipts={receipts}/>
    <button className="btn" onClick={()=>void exportAudit()} disabled={!receipts.length}>导出可读对账</button>
    {notice&&<p role="status">{notice}</p>}
    <div className="request-audit-list">{receipts.slice(0,limit).map(row=><div className="request-audit-row" key={row.requestId}>
      <strong>{row.audit!.outcome} · {row.audit!.providerId} / {row.audit!.model}</strong>
      <p>用户选择：{row.audit!.selectedProviderId} / {row.audit!.selectedModel} · 路由：{row.audit!.routeReason} · 重试 {row.audit!.retryAttempt}</p>
      <p>{row.uncertaintyUnits?(row.cost>0?'已记录 ¥'+row.cost.toFixed(6)+'，仍有未确认费用':'金额未知，需对账'):'已计价 ¥'+row.cost.toFixed(6)} · 报告模型：{row.audit!.reportedModel??'未知'}</p>
      <code>任务 {row.audit!.taskId??'未记录'} / 尝试 {row.audit!.attemptId??'未记录'}<br/>请求 {row.requestId} / 上游 {row.audit!.providerReceiptId??'未返回'}</code>
      <details><summary>原始Token、前缀诊断与费率快照</summary><pre>{JSON.stringify({rawTokens:row.audit!.rawTokens??'未知',cache:row.audit!.cache??'未记录缓存观测',cachePrefix:row.audit!.cachePrefix??'未记录前缀诊断',contextEpoch:row.audit!.contextEpoch??'未记录已提交的上下文整理',cachePolicy:row.audit!.cachePolicy??'未记录缓存策略',performance:row.audit!.performance??'未记录请求计时',pricing:row.audit!.pricing??'未知',reasoning:row.audit!.reasoning??'未记录'},null,2)}</pre></details>
    </div>)}</div>
    {receipts.length>limit&&<button className="btn" onClick={()=>setLimit(v=>v+20)}>再显示20条</button>}
  </SettingsDisclosure>;
}
