import { Select } from './ui/Select';
import { useState } from 'react';
import type { LocalToolTransfer } from '../api/localToolTransfer';
import type { TransferView } from '../api/localToolTransferTypes';
export function LocalToolTransferReview({view,controller,disabled}: {view: TransferView; controller: LocalToolTransfer; disabled: boolean}) {
  const [cases,setCases] = useState<string[]>([]); const [license,setLicense] = useState('UNLICENSED'); const [privacy,setPrivacy] = useState(false); const [confirmed,setConfirmed] = useState('');
  const [pending, setPending] = useState(false);
  const [bindings,setBindings] = useState<string[]>([]); const review = view.review; if (!review) return null;
  return <section className="local-tool-section"><h2>2 · 逐项审阅规则、来源与数据</h2><p className="local-tool-warning">{review.warning}</p>
    <p>源版本 v{review.package.version} · 历史最高 v{review.package.highWatermark} · {review.package.cases.length} 案例 · 已包含 {review.package.blobs.filter(blob => blob.content !== null).length}/{review.package.blobs.length} 份不同内容。</p>
    <p>开放包 v{review.package.schemaVersion} · {review.package.engine} · 独立运行 Node 22 / 24</p>
    {review.package.version < review.package.highWatermark && <p className="local-tool-warning" role="status">
      历史快照 v{review.package.version}，不含后续版本的规则和案例。{view.mode === 'import' && '本机重验后可登记为独立副本。'}
    </p>}
    {view.mode === 'export' && <><label>工具/样本许可声明<Select value={license} disabled={disabled} onChange={event => { setLicense(event.target.value); setConfirmed(''); setPending(true); }}><option>UNLICENSED</option><option>CC0-1.0</option><option>MIT</option></Select></label><p>默认不带任何 CSV 字节；案例标签、规则值、修订原因仍保留，请自行脱敏并检查。选中一例即包含该例输入、正确期望与旧期望。</p>
      {review.package.cases.map(item => <label key={item.id} className="local-tool-check"><input type="checkbox" disabled={disabled} checked={cases.includes(item.id)} onChange={event => {setConfirmed('');setPending(true);setCases(previous => event.target.checked ? [...previous,item.id] : previous.filter(id => id !== item.id));}} />包含获准案例：{item.label}（{item.role}）</label>)}
      <label className="local-tool-check"><input type="checkbox" checked={privacy} disabled={disabled} onChange={event => {setPrivacy(event.target.checked);setConfirmed('');}} />我有权导出并已审阅隐私和许可；自行脱敏不等于绝对匿名。</label>
      <button disabled={disabled || !privacy} onClick={() => {setConfirmed('');void controller.action({kind:'previewExport',license,caseIds:cases,confirmed:privacy}).then(() => { if (!controller.getSnapshot().error) setPending(false); });}}>更新实际导出预览</button>{pending && <p className="local-tool-warning">选择已变化，须更新并重审实际预览后才能导出。</p>}</>}
    <details className="local-tool-details"><summary>实际完整 JSON（包含获准样本时会显示数据）</summary><pre>{review.canonicalJson}</pre></details>
    <details className="local-tool-details"><summary>版本来源链与未携带的历史载荷</summary><ul>{review.package.lineage.map(node => <li key={node.sourceId}>v{node.version} · <code>{node.sourceId}</code> · {node.payloadIncluded ? '当前规则/案例快照' : '仅来源元数据，不可恢复/执行'}</li>)}</ul></details>
    {view.mode === 'import' && <><p>缺失内容须单独选择与所列散列完全匹配的本机文件。一次批准只读/新副本保存，不转移旧机路径或授权。</p>{review.missing.map(blob => <div className="local-tool-transfer-binding" key={blob.sha256}><code>{blob.sha256}</code><span>{blob.bytes} 字节</span><label className="local-tool-check"><input type="checkbox" disabled={disabled} checked={bindings.includes(blob.sha256)} onChange={event => setBindings(previous => event.target.checked ? [...previous,blob.sha256] : previous.filter(value => value !== blob.sha256))} />允许本机重绑并保存新副本</label><button disabled={disabled || !bindings.includes(blob.sha256)} onClick={() => void controller.action({kind:'bind',sha256:blob.sha256,confirmed:bindings.includes(blob.sha256)})}>选择匹配的本机文件</button></div>)}</>}
    {view.mode === 'export' && <><label className="local-tool-check"><input type="checkbox" disabled={disabled || pending} checked={confirmed === review.id && privacy} onChange={event => setConfirmed(event.target.checked ? review.id : '')} />我再次审阅实际 JSON、许可、来源链和本次目录，确认导出此预览。</label><button disabled={disabled || pending || !privacy || confirmed !== review.id || !view.destination} onClick={() => void controller.action({kind:'export',reviewId:review.id,confirmed:confirmed === review.id && privacy})}>确认导出开放包与静态源码</button></>}
  </section>;
}
