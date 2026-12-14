import { useState } from 'react';
import type { LocalToolMaintenance } from '../api/localToolMaintenance';
import type { MaintenanceView } from '../api/localToolMaintenanceTypes';
export function LocalToolMaintenanceVersions({ view, disabled, controller }: { view: MaintenanceView; disabled: boolean; controller: LocalToolMaintenance }) {
  const [versionConfirm, setVersionConfirm] = useState(''); const [reason, setReason] = useState('');
  const [purgeConfirm, setPurgeConfirm] = useState(''); const [auditConfirm, setAuditConfirm] = useState('');
  return <section className="local-tool-section"><h2>5 · 版本、回退与隐私</h2><p>当前活动基线 v{view.baseline.version}。切换前独立重验目标版全部案例。旧成果和运行历史不会撤销或改写。</p>
    <div className="local-tool-maintenance-versions">{view.versions.map(version => <article key={version.id}><h3>v{version.version} · {version.contract.name} {version.id === view.baseline.id && <span>当前活动基线</span>}</h3>
      <p><code>{version.id}</code></p><div className="local-tool-library-actions">
        <button disabled={disabled || version.id === view.baseline.id} onClick={() => { setVersionConfirm(''); void controller.action({ kind: 'reviewVersion', id: version.id }); }}>重验并审阅切换/回退</button>
        <button disabled={disabled || version.id === view.baseline.id || version.version < 2 || !version.manifest.name.endsWith('.version.json')} onClick={() => { setPurgeConfirm(''); void controller.action({ kind: 'reviewPurge', id: version.id }); }}>审阅删除此版本样本副本</button></div></article>)}</div>
    <p className="local-tool-hint">此删除入口仅支持非活动 W 版本的自产副本；导入版本可在工具库移除登记，物理文件按开放迁移说明单独核对处理。</p>
    {view.review && <div className="local-tool-warning"><h3>目标 v{view.review.target.version} · 重验 {view.review.caseCount} 案例</h3><p>{view.review.warning}</p>
      <label>切换原因<input disabled={disabled} value={reason} maxLength={1000} onChange={event => { setReason(event.target.value); setVersionConfirm(''); }} /></label>
      <label className="local-tool-check"><input disabled={disabled} type="checkbox" checked={versionConfirm === view.review.id} onChange={event => setVersionConfirm(event.target.checked ? view.review!.id : '')} />确认该目标、基线和回退限制</label>
      <button disabled={disabled || !reason.trim() || versionConfirm !== view.review.id} onClick={() => { const reviewId = view.review!.id; setVersionConfirm(''); void controller.action({ kind: 'switch', reviewId, reason, confirmed: true }); }}>确认切换活动版本</button></div>}
    {view.purgeReview && <div className="local-tool-warning"><h3>不可逆删除 · 精确副本清单</h3><p>{view.purgeReview.warning}</p>
      <ul>{view.purgeReview.sources.map(source => <li key={source.path}><code>{source.path}</code> · {source.bytes} 字节 · {source.sha256}</li>)}</ul>
      <p>提交开始后不可中断；若中断进程或部分失败，请按审计核对实际文件，不能假称全部删除。</p>
      <label className="local-tool-check"><input type="checkbox" disabled={disabled} checked={purgeConfirm === view.purgeReview.id} onChange={event => setPurgeConfirm(event.target.checked ? view.purgeReview!.id : '')} />确认物理删除上述自产副本，并理解该版无法再次使用或回退</label>
      <button disabled={disabled || purgeConfirm !== view.purgeReview.id} onClick={() => { const reviewId = view.purgeReview!.id; setPurgeConfirm(''); void controller.action({ kind: 'purge', reviewId, confirmed: true }); }}>删除确认清单中的副本</button></div>}
    <details className="local-tool-details"><summary>本工具版本审计（{view.changes.length} / 全库最多 200）</summary>
      <p>达到容量不自动淘汰；可逐项明确清理审计元数据，不删除规则或文件。删除开始不代表删除已完成。</p>
      {view.changes.map(change => <article key={change.id}><p>{new Date(change.at).toLocaleString()} · {change.kind} · {change.reason}</p>
        <p><code>{change.fromId}</code> → <code>{change.toId}</code></p>
        <label className="local-tool-check"><input disabled={disabled} type="checkbox" checked={auditConfirm === change.id + view.catalogRevision} onChange={event => setAuditConfirm(event.target.checked ? change.id + view.catalogRevision : '')} />只移除此条审计</label>
        <button disabled={disabled || auditConfirm !== change.id + view.catalogRevision} onClick={() => { setAuditConfirm(''); void controller.action({ kind: 'clearAudit', id: change.id, revision: view.catalogRevision, confirmed: true }); }}>确认清理此条审计</button></article>)}</details>
  </section>;
}
