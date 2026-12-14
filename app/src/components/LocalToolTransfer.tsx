import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createLocalToolTransfer, type LocalToolTransfer as Controller } from '../api/localToolTransfer';
import { TRANSFER_LABELS } from '../api/localToolTransferTypes';
import { useDialogFocus } from './useDialogFocus';
import { I } from './Icons';
import { TaskArtifacts } from './TaskArtifacts';
import { LocalToolTransferReview } from './LocalToolTransferReview';
import '../styles/local-tools.css';
import '../styles/local-tool-transfer.css';
export function LocalToolTransfer({ registrationId, onClose, controller: supplied }: { registrationId?: string; onClose: () => void; controller?: Controller }) {
  const [controller] = useState(() => supplied ?? createLocalToolTransfer(registrationId)); const state = useSyncExternalStore(controller.subscribe,controller.getSnapshot);
  const [allowed, setAllowed] = useState(false); const [activation, setActivation] = useState(''); const [toolId, setToolId] = useState(''); const [name, setName] = useState('');
  const lifecycle = useRef(0); const disabled = !!state.busy; const close = () => { if (!state.busy) onClose(); }; const ref = useDialogFocus<HTMLElement>(true,close);
  useEffect(() => { lifecycle.current += 1; void controller.start(); return () => { const version = ++lifecycle.current; queueMicrotask(() => { if (version === lifecycle.current) void controller.dispose().catch(() => console.warn('资产窗口释放失败，请重开应用核对隔离状态。')); }); }; },[controller]);
  const view = state.view; const review = view?.review; const send = controller.action;
  const identityDirty = !!view?.localContract && (!!toolId && toolId !== view.localContract.toolId || !!name && name !== view.localContract.name);
  return <div className="modal-mask local-tool-mask"><section ref={ref} role="dialog" aria-modal="true" aria-labelledby="tool-transfer-title" className="local-tool-maker local-tool-transfer" tabIndex={-1}>
    <header className="local-tool-header"><div><p className="local-tool-eyebrow">本地小工具 · 开放资产</p><h1 id="tool-transfer-title">工具属于你，迁移须重新确认</h1><p>不上传、不联网、不执行陌生代码；不需要模型。</p></div><button className="icon-btn" aria-label="关闭开放资产" disabled={disabled} onClick={close}><I name="i-x" size={18} /></button></header>
    <div className="local-tool-body">{state.error && <p role="alert" className="local-tool-error">{state.error}</p>}{state.busy && <p role="status">{TRANSFER_LABELS[state.busy] ?? '处理本地资产'}… <button onClick={() => void controller.cancel()}>请求停止</button></p>}
    {view?.notice && <p className="local-tool-hint" role="status">{view.notice}</p>}
    {view?.mode === 'import' && !view.completed && <section className="local-tool-section"><h2>1 · 选择与隔离，不自动激活</h2><p>仅支持公开 JSON 数据包；不接受 ZIP、脚本、安装程序或 Hook。32 MiB、最多 16 案例，失败不改已有工具。</p>
      <label className="local-tool-check"><input type="checkbox" checked={allowed} disabled={disabled} onChange={event => setAllowed(event.target.checked)} />允许只读所选包、隔离保存其中获准样本；理解内容散列不是安全签名。</label>
      <button disabled={disabled || !allowed} onClick={() => { setActivation(''); void send({kind:'pick',confirmed:allowed}); }}>选择开放包并隔离核验</button><button disabled={disabled || !review} onClick={() => { setActivation(''); void send({kind:'discard'}); }}>丢弃隔离副本</button></section>}
    {review && view && <LocalToolTransferReview view={view} controller={controller} disabled={disabled || view.completed} />}
    {review && view?.mode === 'import' && !view.completed && <section className="local-tool-section"><h2>3 · 新副本与本机授权</h2><p>只允许新副本，不覆盖或自动合并同名版本。当前已保存：<code>{view.localContract?.toolId}</code> · {view.localContract?.name}；工具标识必须唯一。</p>{identityDirty && <p className="local-tool-warning">名称/标识输入尚未保存，先保存再回归和登记。</p>}
      <label>新副本标识<input value={toolId} disabled={disabled} onChange={event => { setToolId(event.target.value); setActivation(''); }} placeholder={review.package.contract.toolId.slice(0,43) + '-copy'} /></label>
      <label>本机名称<input value={name} disabled={disabled} onChange={event => { setName(event.target.value); setActivation(''); }} placeholder={review.package.contract.name} /></label>
      <button disabled={disabled || !toolId.trim() || !name.trim()} onClick={() => { setActivation(''); void send({kind:'copyIdentity',toolId,name}); }}>保存新副本标识</button>
      {!!review.conflicts.length && <p className="local-tool-error">此标识已存在，需保存另一新副本标识：{review.conflicts.join('、')}</p>}
    </section>}
    {review && view && !view.completed && <section className="local-tool-section"><h2>{view.mode === 'export' ? '3 · 新空导出目录' : '4 · 新空资产目录与独立重验'}</h2><p>目录：<code>{view.destination?.path ?? '尚未授权'}</code></p><button disabled={disabled} onClick={() => { setActivation(''); void send({kind:'destination'}); }}>选择本次新空目录</button>
      {view.mode === 'import' && <><p>包内的旧通过状态不作为本机证据；全案例含历史预期重绑后，用同一 Rust 引擎本机回归。</p><button disabled={disabled || identityDirty || !view.destination || !!review.missing.length || !!review.conflicts.length} onClick={() => { setActivation(''); void send({kind:'verify'}); }}>本机重验全部案例</button>
        {view.proofs.map(proof => <p key={proof.caseId} className={proof.passed ? 'local-tool-success' : 'local-tool-error'}>{proof.caseId} · {proof.passed ? '符合独立预期' : '不符合预期'} · {proof.rejected ? '整批拒绝' : '输出'} · 差异 {proof.differenceCount}</p>)}
        {view.verificationId && <><label className="local-tool-check"><input type="checkbox" disabled={disabled || identityDirty} checked={activation === view.verificationId} onChange={event => setActivation(event.target.checked ? view.verificationId! : '')} />我审阅了本机规则、来源、全部回归与限制，确认登记新副本；不恢复旧机权限。</label><button disabled={disabled || identityDirty || activation !== view.verificationId} onClick={() => void send({kind:'activate',verificationId:view.verificationId!,confirmed:activation === view.verificationId})}>独立重验并登记新副本</button></>}
      </>}
    </section>}
    {!!view?.artifacts.length && <section className="local-tool-section"><h2>本次成果与散列</h2><TaskArtifacts workspacePath={view.destination?.path} artifacts={view.artifacts.map(item => ({id:item.path,path:item.path,title:item.path.replaceAll(String.fromCharCode(92),'/').split('/').at(-1) || item.path,kind:'change',status:'ok',detail:item.bytes + ' 字节 · SHA-256 ' + item.sha256}))} /><details><summary>完整散列清单</summary><pre>{JSON.stringify(view.artifacts,null,2)}</pre></details></section>}
    <p className="local-tool-hint">当前版本为可运行快照，其他版本链仅元数据。独立 Node 22/24 运行是技术用户可选路径，普通用户无需另装组件。真实跨机验收尚未执行。</p></div></section></div>;
}
