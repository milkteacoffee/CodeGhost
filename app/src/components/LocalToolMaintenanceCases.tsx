import { Select } from './ui/Select';
import { useState } from 'react';
import type { LocalToolMaintenance } from '../api/localToolMaintenance';
import { CATEGORY_LABELS, ROLE_LABELS, type CaseRole, type MaintenanceCase, type MaintenanceView } from '../api/localToolMaintenanceTypes';
export function LocalToolMaintenanceCases({ view, disabled, controller }: { view: MaintenanceView; disabled: boolean; controller: LocalToolMaintenance }) {
  const [label, setLabel] = useState(''); const [role, setRole] = useState<Exclude<CaseRole, 'protected'>>('newRule');
  const [reject, setReject] = useState(false); const [privacy, setPrivacy] = useState<MaintenanceCase['privacy']>('approvedLocal');
  const [allow, setAllow] = useState(false); const [revision, setRevision] = useState<{ id: string; reason: string; reject: boolean; confirmed: boolean }>();
  return <section className="local-tool-section"><h2>2 · 独立案例与不可变预期</h2>
    <p>继承全部旧案例；本次另加新规则、历史错误及独立保留样本。最多 16 案例、每案 8 输入；所有样本及历史预期合计 12 MiB。原文件只读。</p>
    <div className="local-tool-grid"><label>案例名称<input maxLength={80} value={label} disabled={disabled} onChange={event => { setLabel(event.target.value); setAllow(false); }} /></label>
      <label>案例角色<Select value={role} disabled={disabled} onChange={event => { setRole(event.target.value as typeof role); setAllow(false); }}>
        <option value="newRule">新规则样本</option><option value="historyError">历史错误/例外</option><option value="holdout">独立保留样本（不发送模型）</option></Select></label>
      <label>隐私选择<Select value={privacy} disabled={disabled} onChange={event => { setPrivacy(event.target.value as typeof privacy); setAllow(false); }}>
        <option value="approvedLocal">批准仅在本地保存副本</option><option value="sanitizedByUser">我已自行脱敏，再保存本地副本</option></Select></label>
      <label className="local-tool-check"><input type="checkbox" checked={reject} disabled={disabled} onChange={event => { setReject(event.target.checked); setAllow(false); }} />本案例预期整批拒绝，不生成输出</label></div>
    <p className="local-tool-hint">平台不声称自动脱敏。正常输出的期望须由你独立核对，不选择候选输出来刷绿。</p>
    <label className="local-tool-check"><input type="checkbox" checked={allow} disabled={disabled} onChange={event => setAllow(event.target.checked)} />确认以上角色/隐私；仅本地读取和保存所选输入及独立预期。</label>
    <button disabled={disabled || !allow || !label.trim()} onClick={() => { setAllow(false); void controller.action({ kind: 'addCase', request: { role, label, expectReject: reject, privacy, confirmed: true } }); }}>选择案例文件</button>
    <button disabled={disabled} onClick={() => void controller.action({ kind: 'diagnose' })}>按旧规则诊断变化（不授权维护）</button>
    <div className="local-tool-maintenance-cases">{view.cases.map(item => {
      const diagnosis = view.diagnoses.find(entry => entry.caseId === item.id);
      return <article key={item.id}><h3>{item.label} <span>{ROLE_LABELS[item.role]} · {item.inherited ? '受保护继承' : '本次新增'}</span></h3>
        <p>{item.expected.kind === 'reject' ? '预期：整批拒绝' : '独立期望：' + item.expected.source.name} · {item.privacy === 'sanitizedByUser' ? '用户已脱敏' : '本地授权副本'}</p>
        <details><summary>来源与预期历史（{item.revisions.length}）</summary><ul>{item.inputs.map(source => <li key={source.path}><code>{source.path}</code> · {source.bytes} 字节 · SHA-256 {source.sha256}</li>)}</ul>
          {item.expected.kind === 'output' && <p><code>{item.expected.source.path}</code> · SHA-256 {item.expected.source.sha256}</p>}
          {item.revisions.map((old, index) => <p key={index}>{new Date(old.at).toLocaleString()} · {old.reason} · 原预期：{old.previous.kind === 'reject' ? '拒绝' : old.previous.source.path}</p>)}</details>
        {diagnosis && <p className={diagnosis.matchesExpected ? 'local-tool-success' : 'local-tool-warning'}>{CATEGORY_LABELS[diagnosis.category]}：{diagnosis.evidence}</p>}
        {!item.inherited && <button disabled={disabled} onClick={() => void controller.action({ kind: 'removeCase', id: item.id })}>移除草稿案例（不删原文件）</button>}
        <button disabled={disabled || !view.intent.allowed.includes('expectations') || view.intent.compatibility !== 'explicitBreaking'} onClick={() => setRevision({ id: item.id, reason: '', reject: false, confirmed: false })}>单独审阅预期修订</button>
        {revision?.id === item.id && <div className="local-tool-warning"><p>只由你修改正确答案；旧期望完整保留。改预期会撤销当前候选与回归。</p>
          <label>本项修改原因<textarea maxLength={4000} value={revision.reason} disabled={disabled} onChange={event => setRevision({ ...revision, reason: event.target.value, confirmed: false })} /></label>
          <label className="local-tool-check"><input type="checkbox" checked={revision.reject} disabled={disabled} onChange={event => setRevision({ ...revision, reject: event.target.checked, confirmed: false })} />改为明确预期拒绝；否则重新选择独立期望文件</label>
          <label className="local-tool-check"><input type="checkbox" checked={revision.confirmed} disabled={disabled} onChange={event => setRevision({ ...revision, confirmed: event.target.checked })} />我独立确认该案例的新预期及原因，不是让模型改答案</label>
          <button disabled={disabled || !revision.confirmed || !revision.reason.trim()} onClick={() => { const pending = revision; setRevision(undefined); void controller.action({ kind: 'revise', ...pending }); }}>确认本项预期修订</button>
          <button disabled={disabled} onClick={() => setRevision(undefined)}>取消修订</button></div>}
      </article>;
    })}</div>
  </section>;
}
