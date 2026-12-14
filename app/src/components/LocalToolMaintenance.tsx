import { Select } from './ui/Select';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createLocalToolMaintenance, type LocalToolMaintenance as Controller } from '../api/localToolMaintenance';
import { CATEGORY_LABELS, ROLE_LABELS, SCOPE_LABELS, type Category, type ChangeScope } from '../api/localToolMaintenanceTypes';
import type { CsvDelimiter } from '../api/localToolTypes';
import { useAppState } from '../store/store';
import { useDialogFocus } from './useDialogFocus';
import { I } from './Icons';
import { LocalToolRules } from './LocalToolRules';
import { LocalToolMaintenanceCases } from './LocalToolMaintenanceCases';
import { LocalToolMaintenanceVersions } from './LocalToolMaintenanceVersions';
import { TaskArtifacts } from './TaskArtifacts';
import '../styles/local-tools.css';
import '../styles/local-tool-maintenance.css';

const BUSY_LABELS: Record<string, string> = { opening: '核验活动版本', saving: '检查草稿授权', previewing: '准备实际发送预览', proposing: '等待模型合同建议',
  snapshot: '读取维护状态', invalidate: '撤销旧验证', diagnose: '按旧规则诊断', update: '更新草稿', addCase: '选择独立案例', removeCase: '移除草稿案例',
  revise: '修订独立预期', destination: '选择新资产目录', freeze: '冻结候选', regress: '执行全部案例回归', activate: '重验并切换版本',
  reviewVersion: '重验目标版本', switch: '确认版本切换', preview: '准备案例预览', reviewPurge: '核验删除清单', purge: '删除已确认副本', clearAudit: '清理指定审计' };

export function LocalToolMaintenance({ registrationId, onClose, controller: supplied }: { registrationId: string; onClose: () => void; controller?: Controller }) {
  const app = useAppState(['model', 'providerId']); const [controller] = useState(() => supplied ?? createLocalToolMaintenance(registrationId));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [freezeConfirm, setFreezeConfirm] = useState<typeof state.draft>();
  const [requestConfirm, setRequestConfirm] = useState<typeof state.request>();
  const [regressionConfirm, setRegressionConfirm] = useState(''); const [selectedCases, setSelectedCases] = useState<string[]>([]);
  const lifecycle = useRef(0); const close = () => { if (!state.busy) onClose(); };
  const ref = useDialogFocus<HTMLElement>(true, close);
  useEffect(() => {
    lifecycle.current += 1; void controller.start();
    return () => { const cleanup = ++lifecycle.current; queueMicrotask(() => { if (lifecycle.current === cleanup) void controller.dispose().catch(() => console.warn('维护会话释放失败，请重新打开应用检查版本状态。')); }); };
  }, [controller]);
  const view = state.view; const draft = state.draft; const disabled = !!state.busy || !!view?.activated;
  const editIntent = (patch: Partial<NonNullable<typeof draft>['intent']>) => { if (draft) controller.edit({ ...draft, intent: { ...draft.intent, ...patch } }); };
  return <div className="modal-mask local-tool-mask"><section ref={ref} className="local-tool-maker local-tool-maintenance" role="dialog" aria-modal="true" aria-labelledby="maintenance-title" tabIndex={-1}>
    <header className="local-tool-header"><div><p className="local-tool-eyebrow">本地小工具 · 维护与回归</p><h1 id="maintenance-title" data-dialog-initial tabIndex={-1}>保护旧行为，再修改规则</h1>
      <p>{view ? view.baseline.contract.name + ' · 基线 v' + view.baseline.version : '正在读取固定版本…'} · 日常纯规则执行不调用模型</p></div><button className="icon-btn" aria-label="关闭维护" disabled={!!state.busy} onClick={close}><I name="i-x" size={18} /></button></header>
    <div className="local-tool-body">
      <div className="local-tool-maintenance-status" aria-live="polite">{state.busy ? '正在处理：' + (BUSY_LABELS[state.busy] ?? '本地维护') : state.notice || '全程可手工维护；不会自动付费修复。'}{state.busy && <button onClick={() => void controller.cancel()}>停止本次操作</button>}</div>
      {state.error && <p className="local-tool-error" role="alert">{state.error}</p>}
      {view && draft && <>
        <section className="local-tool-section"><h2>1 · 修改目标与保护范围</h2><p>格式错误或运行失败不是自动修改授权。先用下方案例诊断，再明确要改什么；未授权规则和所有旧案例受保护。</p>
          <details className="local-tool-details"><summary>固定基线规则与身份</summary><p>清单 SHA-256：<code>{view.baseline.id}</code></p><pre>{JSON.stringify(view.baseline.contract, null, 2)}</pre></details>
          <div className="local-tool-grid"><label>变化分类<Select disabled={disabled} value={draft.intent.category} onChange={event => editIntent({ category: event.target.value as Category })}>{Object.entries(CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></label>
            <label>兼容政策<Select disabled={disabled} value={draft.intent.compatibility} onChange={event => editIntent({ compatibility: event.target.value as typeof draft.intent.compatibility })}><option value="preserve">保护既有预期</option><option value="explicitBreaking">显式不兼容（预期仍需逐项确认）</option></Select></label></div>
          <label>明确的修改目标、业务例外与原因<textarea rows={3} maxLength={4000} value={draft.intent.notes} disabled={disabled} onChange={event => editIntent({ notes: event.target.value })} /></label>
          <fieldset disabled={disabled}><legend>允许变化（其余保持原样）</legend><div className="local-tool-maintenance-scopes">{Object.entries(SCOPE_LABELS).map(([scope, label]) => <label key={scope} className="local-tool-check"><input type="checkbox" checked={draft.intent.allowed.includes(scope as ChangeScope)} onChange={event => editIntent({ allowed: event.target.checked ? [...draft.intent.allowed, scope as ChangeScope] : draft.intent.allowed.filter(item => item !== scope) })} />{label}</label>)}</div></fieldset>
          <label className="local-tool-inline-label">新合同分隔符<Select disabled={disabled} value={draft.contract.delimiter} onChange={event => controller.edit({ ...draft, contract: { ...draft.contract, delimiter: event.target.value as CsvDelimiter } })}><option value="comma">逗号</option><option value="semicolon">分号</option><option value="tab">Tab</option></Select></label>
          <LocalToolRules contract={draft.contract} disabled={disabled} lockToolId editableFields onChange={contract => controller.edit({ ...draft, contract })} />
          <button disabled={disabled || !state.dirty} onClick={() => void controller.save()}>检查授权并保存草稿（不激活）</button>
        </section>
        <LocalToolMaintenanceCases view={view} disabled={disabled || state.dirty} controller={controller} />
        <section className="local-tool-section"><h2>3 · 可选 AI 建议：先审阅，再发送</h2><p>AI 只建议合同；不能改样本、正确答案或权限。复用当前模型、费用预算、用量和停止机制，单次请求不自动重试。</p>
          <p>目标 {app.providerId} / {app.model || '未配置模型'} · 本窗口已发起 {state.modelRequests} 次建议请求。手工维护/本地回归不调用模型；发送、失败或取消可能计费，未知价格不当零费用，准确费用看用量台账。</p>
          <fieldset disabled={disabled || state.dirty}><legend>明确选择可发送预览的本次制作案例（最多 3；继承/保留样本不发送）</legend>{view.cases.filter(item => !item.inherited && item.role !== 'holdout').map(item => <label className="local-tool-check" key={item.id}><input type="checkbox" checked={selectedCases.includes(item.id)} onChange={event => { setSelectedCases(event.target.checked ? [...selectedCases, item.id] : selectedCases.filter(id => id !== item.id)); setRequestConfirm(undefined); }} />{item.label}</label>)}</fieldset>
          <button disabled={disabled || state.dirty} onClick={() => void controller.prepareProposal(selectedCases.filter(id => view.cases.some(item => item.id === id && !item.inherited && item.role !== 'holdout')), app.providerId, app.model)}>预览实际发送请求</button>
          {state.request && <><p>{state.costPreview}</p><pre aria-label="实际维护模型请求">{JSON.stringify(state.request, null, 2)}</pre><label className="local-tool-check"><input type="checkbox" disabled={disabled} checked={requestConfirm === state.request} onChange={event => setRequestConfirm(event.target.checked ? state.request : undefined)} />同意向以上模型发送这份请求，理解潜在费用</label>
            <button disabled={disabled || requestConfirm !== state.request} onClick={() => { const request = state.request; setRequestConfirm(undefined); void controller.propose(true, request); }}>仅本次授权模型建议</button></>}
        </section>
        <section className="local-tool-section"><h2>4 · 候选、完整回归与影响确认</h2><p>最多 3 次完整回归；激活前再独立重验。每案例最多 20,000 行、64 列、输出 4 MiB；协作检查 10 秒。失败/超限保留旧版，不改变预期。</p>
          <button disabled={disabled || state.dirty} onClick={() => void controller.action({ kind: 'destination' })}>选择新版本空资产目录</button><p><code>{view.destination?.path || '尚未选择'}</code></p>
          <label className="local-tool-check"><input type="checkbox" disabled={disabled || state.dirty} checked={freezeConfirm === draft} onChange={event => setFreezeConfirm(event.target.checked ? draft : undefined)} />确认本次目标、范围、样本/历史预期和本地保存</label>
          <button disabled={disabled || state.dirty || freezeConfirm !== draft} onClick={() => { setFreezeConfirm(undefined); void controller.action({ kind: 'freeze', confirmed: true }); }}>冻结独立候选</button>
          {view.candidate && <><p>v{view.candidate.version} 候选：<code>{view.candidate.id}</code> · 基线 v{view.candidate.baselineVersion} · {view.candidate.cases.length} 案例</p>
            <details open className="local-tool-details"><summary>旧新规则差异与适用范围</summary>{view.candidate.differences.length ? view.candidate.differences.map(item => <article key={item.scope}><h3>{SCOPE_LABELS[item.scope]}</h3><div className="local-tool-maintenance-diff"><pre>旧：{JSON.stringify(item.before, null, 2)}</pre><pre>新：{JSON.stringify(item.after, null, 2)}</pre></div></article>) : <p>合同内容未变；本次增加/确认回归案例。</p>}<p>{view.candidate.intent.notes}</p></details>
            <button disabled={disabled || view.trials >= 3} onClick={() => { setRegressionConfirm(''); void controller.action({ kind: 'regress', candidateId: view.candidate!.id }); }}>执行全部旧新案例回归（{view.trials}/3）</button></>}
          {view.regression && <><h3 className={'local-tool-status ' + (view.regression.passed ? 'passed' : 'failed')}>{view.regression.passed ? '全部案例符合独立预期，尚未切换' : '回归未通过，旧版保持活动'}</h3>
            {view.regression.cases.map(item => <details className="local-tool-details" key={item.id}><summary>{item.passed ? '符合预期' : '失败'} · {item.label} · {ROLE_LABELS[item.role]} · 旧规则{item.baselinePassed ? '符合当前预期' : '不符合当前预期'}</summary><p>{CATEGORY_LABELS[item.diagnostic]} · {item.error || '完整单元格核对'}</p>{item.verification && <><p>差异 {item.verification.differenceCount} · 异常 {item.verification.counts.rejected} · 显式过滤 {item.verification.counts.skipped}</p><pre>{JSON.stringify(item.verification.differences, null, 2)}</pre></>}</details>)}
            <ul>{view.regression.uncovered.map(item => <li key={item}>{item}</li>)}</ul><p>模型费用：{state.modelRequests} 次发起，按现有用量台账结算；此回归/切换不发模型请求。</p>
            <label className="local-tool-check"><input type="checkbox" disabled={disabled || !view.regression.passed} checked={regressionConfirm === view.regression.verificationId} onChange={event => setRegressionConfirm(event.target.checked ? view.regression!.verificationId : '')} />我审阅了规则、样本差异、费用与未覆盖风险，同意切换这个候选</label>
            <button className="local-tool-primary" disabled={disabled || !view.regression.passed || regressionConfirm !== view.regression.verificationId} onClick={() => { const report = view.regression!; setRegressionConfirm(''); void controller.action({ kind: 'activate', candidateId: report.candidateId, verificationId: report.verificationId, confirmed: true }); }}>独立重验并激活新版本</button></>}
          {view.activated && <p className="local-tool-success" role="status">活动版本已切换为 v{view.activated.version}；旧规则及历史仍保留。关闭后重新打开工具库查看。</p>}
          {!!view.artifacts.length && <TaskArtifacts workspacePath={view.destination?.path} artifacts={view.artifacts.map(item => ({ id: item.path, path: item.path, title: item.path.replaceAll(String.fromCharCode(92), '/').split('/').at(-1) || item.path, kind: 'change', status: 'ok', detail: item.bytes + ' 字节 · SHA-256 ' + item.sha256 }))} />}
        </section>
        <LocalToolMaintenanceVersions view={view} disabled={disabled || state.dirty} controller={controller} />
      </>}
    </div></section></div>;
}
