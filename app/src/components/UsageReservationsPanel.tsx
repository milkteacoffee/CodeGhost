import { HelpDetails } from './HelpDetails';
import { SettingsDisclosure } from './SettingsDisclosure';
import { useEffect, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { subscribePersistence } from '../api/persistentKv';
import { readCachedSharedUsageBudget, readSharedUsageBudget, reconcileUsageHistory, reconcileUsageReservation } from '../api/usageReservations';
import { reconciliationCoverage, usageUncertainty } from '../api/usageReservationBalance';
import { exportUsageReservations } from '../api/usageReservationExport';
import { Tooltip } from './Tooltip';

const labels = { reserved: '待发送预占', sent: '已发送待结算', settled: '已按用量结算', uncertain: '费用待核对', reconciled: '已人工核对', released: '发送前已释放' };
function parsedAmount(text: string): number {
  if (!/^\d+(?:\.\d+)?$/.test(text.trim())) throw new Error('请输入非负核对金额；0也需要明确输入并确认');
  const value = Number(text);
  if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) throw new Error('核对金额无效');
  return value;
}

export function UsageReservationsPanel() {
  const [, refresh] = useState(0);
  const [selection, setSelection] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [kind, setKind] = useState<'bill' | 'refund'>('bill');
  const [sequence, setSequence] = useState('1');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  useEffect(() => {
    const unsubscribe = subscribePersistence(() => refresh(value => value + 1));
    const update = () => { void readSharedUsageBudget().then(() => refresh(value => value + 1), () => setStatus('共享预约读取失败，不能视为没有占用；原记录保留。')); };
    update();
    const timer = setInterval(update, 15000);
    return () => { unsubscribe(); clearInterval(timer); };
  }, []);
  let data;
  try { data = readCachedSharedUsageBudget(); }
  catch { return <section className="usage-breakdown" role="alert"><h3>共享预约不可用</h3><p>预约或台账读取失败，原数据保留；请处理存储告警，有限额度不能静默继续。</p></section>; }
  const { state, ledger } = data;
  const coverage = reconciliationCoverage(state, ledger);
  const rows = [...state.requests].sort((left, right) => Number(['settled', 'reconciled', 'released'].includes(left.status)) - Number(['settled', 'reconciled', 'released'].includes(right.status)) || right.createdAt - left.createdAt);
  const history = [...usageUncertainty(ledger, state)].filter(([day, units]) => units > Math.max(0, ...state.history.filter(audit => audit.day === day).map(audit => audit.units)));
  const unresolved = rows.filter(row => ['reserved', 'sent', 'uncertain'].includes(row.status));
  const selected = rows.find(row => row.id === selection);
  const historyDay = selection.startsWith('history:') ? selection.slice(8) : undefined;
  const choose = (value: string) => {
    setSelection(value); setAmount(''); setReference(''); setConfirmed(false); setStatus(''); setKind('bill');
    setSequence(String((rows.find(row => row.id === value)?.audits.at(-1)?.sequence ?? 0) + 1));
  };
  const reconcile = async () => {
    if (busy) return;
    setBusy(true); setStatus('');
    try {
      const cost = parsedAmount(amount);
      if (historyDay) await reconcileUsageHistory(historyDay, cost, reference, confirmed);
      else if (selected) {
        if (!/^[1-9]\d*$/.test(sequence)) throw new Error('账单序号必须是正整数。');
        await reconcileUsageReservation(selected.id, cost, reference, confirmed, { kind, sequence: Number(sequence) });
      }
      else throw new Error('请先选择要核对的请求或历史日期');
      choose('');
      setStatus('核对已保存，原预占与审计记录保留；后续迟到结果仍会检查差异。');
    } catch (error) { setStatus(error instanceof Error ? error.message : '核对未保存，原占用保留'); }
    finally { setBusy(false); }
  };
  const exportReport = async () => {
    if (busy) return;
    setBusy(true); setStatus('');
    try {
      const fresh = await readSharedUsageBudget();
      const content = exportUsageReservations(fresh.state);
      const path = await save({ title: '导出匿名预约对账记录（请选择新文件）', defaultPath: `CodeGhost-预约对账-${Date.now()}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (path) { await invoke('export_usage_report', { path, content }); setStatus('已导出全部预约及核对金额；路由/任务使用匿名编号，不含凭证备注、提示词、响应或密钥。'); }
    } catch { setStatus('对账记录导出失败，原记录保留，请检查存储和目标路径。'); }
    finally { setBusy(false); }
  };
  const start = Math.min(page, Math.max(0, Math.ceil(rows.length / 20) - 1)) * 20;
  return <section className="usage-breakdown usage-reservations" aria-label="共享预算预约与对账">
    {unresolved.length > 0 && <p className="usage-note" role="status">{unresolved.length} 条待核对 · 失败请求也可能计费</p>}
    {status && <p className="usage-feedback" role="status">{status}</p>}
    <SettingsDisclosure label="共享预约与对账" icon="i-clock" summary={rows.length + ' 条记录'}>
    <div className="usage-heading"><h3>预约记录</h3><div className="usage-toolbar">
      <Tooltip label="刷新共享状态" description={busy ? '正在保存或导出，请稍候；原预算占用保留。' : '重新读取 GUI 和 CLI 共用的预算预约；读取失败不释放原占用。'}><button className="btn" disabled={busy} onClick={() => void readSharedUsageBudget().then(() => refresh(value => value + 1), () => setStatus('刷新失败，原占用保留'))}>刷新共享状态</button></Tooltip>
      <Tooltip label="导出预约对账" description={busy ? '正在保存或导出，请稍候；不会重复导出。' : '导出全部匿名预约，不包含提示词、密钥或凭证备注；请选择新文件。'}><button className="btn" disabled={busy} onClick={() => void exportReport()}>导出预约对账</button></Tooltip>
    </div></div>
    <p className="usage-note">已发送及结算预约 · 人工核对 {coverage.confirmed}/{coverage.total}
      {coverage.percent !== null && '（' + coverage.percent + '%）'} · 冲突 {coverage.conflicts} · 未核对 {coverage.total - coverage.confirmed - coverage.conflicts}</p>
    <HelpDetails label="额度与对账说明"><p className="usage-note">GUI 与原生 CLI 共用额度。{unresolved.length} 条预占/待结算；失败、取消和崩溃不代表免费，也不会超时自动释放。预占是本地估计，不是供应商账单硬封顶。</p>
    <p className="usage-note">共 {rows.length} 条，当前展示 {rows.length ? start + 1 : 0}–{Math.min(start + 20, rows.length)} 条；未展示记录仍占用额度，导出包含全部记录。</p></HelpDetails>
    {!!rows.length && <div className="usage-table-wrap"><table className="usage-table"><thead><tr><th>请求 / 实际路由</th><th>状态 / 发起时间</th><th>预占 / 已知金额</th><th>对账</th></tr></thead><tbody>{rows.slice(start, start + 20).map(row => <tr key={row.id}>
      <td><span title={row.id}>{row.id.slice(0, 8)}</span><br /><span>{row.providerId} / {row.model}</span></td>
      <td>{row.status === 'sent' && Date.now() - row.updatedAt > 600000 ? '已发送超时，费用待核对' : labels[row.status]}<br /><time dateTime={new Date(row.createdAt).toISOString()}>{new Date(row.createdAt).toLocaleString()}</time></td>
      <td>¥{row.reserved.toFixed(6)} / ¥{row.cost.toFixed(6)}<br />{row.audits.length} 次人工核对</td>
      <td><Tooltip label="核对此请求" description={busy ? '正在保存或导出，请稍候；当前核对对象不会改变。' : '先停止对应请求，再按供应商账单填写此请求的总费用。'}><button className="btn" disabled={busy} onClick={() => choose(row.id)}>核对此请求</button></Tooltip></td>
    </tr>)}</tbody></table></div>}
    {rows.length > 20 && <div className="usage-budget-actions"><Tooltip label="上一页" description="查看上一页预约，未显示的记录仍计入预算。"><button className="btn" disabled={page === 0} onClick={() => setPage(value => value - 1)}>上一页</button></Tooltip><Tooltip label="下一页" description="查看下一页预约，每页最多显示 20 条。"><button className="btn" disabled={start + 20 >= rows.length} onClick={() => setPage(value => value + 1)}>下一页</button></Tooltip></div>}
    {!!history.length && <details className="usage-details"><summary>历史未知费用（{history.length} 天）</summary><div className="usage-history-actions">
      {history.map(([day, units]) => <Tooltip key={day} label={`${day} 历史未知费用补记`} description={busy ? '正在保存或导出，请稍候；当前核对日期不会改变。' : '核对此日期尚未记录的费用；标记可重叠，不是请求总数。'}><button className="btn" aria-label={`${day} 历史未知费用补记`} disabled={busy} onClick={() => choose(`history:${day}`)}>{day} · {units} 项未知用量标记（可重叠）</button></Tooltip>)}
    </div></details>}
    {(selected || historyDay) && <fieldset disabled={busy} className="usage-reconcile"><legend>{historyDay ? `${historyDay} 历史未知费用补记` : `核对请求 ${selected!.id}`}</legend>
      <p className="usage-note">{historyDay ? '仅补记尚未入账的费用。' : '账单填总额，退款填退款后的剩余总额。'}凭证编号请勿填写密钥或个人信息。</p>
      {selected && <div className="usage-budget-fields">
        <label>凭证类型<select value={kind} onChange={event => {
          setKind(event.target.value === 'refund' ? 'refund' : 'bill'); setAmount(''); setConfirmed(false);
        }}><option value="bill">账单</option><option value="refund">退款</option></select></label>
        <label>账单序号<input inputMode="numeric" value={sequence} onChange={event => { setSequence(event.target.value); setConfirmed(false); }} /></label>
      </div>}
      <div className="usage-budget-fields"><label>{historyDay ? '本次补记金额（元）' : kind === 'refund' ? '退款后净额（元）' : '账单核对总金额（元）'}<input inputMode="decimal" value={amount} onChange={event => { setAmount(event.target.value); setConfirmed(false); }} /></label>
      <label>脱敏凭证编号<input value={reference} maxLength={160} onChange={event => { setReference(event.target.value); setConfirmed(false); }} /></label></div>
      {selected && selected.audits.length > 0 && <details className="usage-details"><summary>历史核对（{selected.audits.length}）</summary>
        <ol>{selected.audits.map((item, index) => <li key={index}>{new Date(item.at).toLocaleString()} · {item.kind === 'refund' ? '退款' : '账单'}
          {item.sequence && ' #' + item.sequence} · {item.previousCost !== undefined && '¥' + item.previousCost.toFixed(6) + ' → '}¥{item.cost.toFixed(6)}</li>)}</ol>
      </details>}
      <label className="usage-reconcile-confirm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />已确认相关请求停止，并已核对全部扣费（包括费用为0的情况）</label>
      <div className="usage-budget-actions"><Tooltip label="保存核对结果" description={busy ? '正在保存或导出，请稍候；不会重复保存。' : '填写金额和脱敏凭证编号，并确认请求已停止且全部扣费已核对。'}><button className="btn primary" disabled={busy || !confirmed || !amount.trim() || !reference.trim()} onClick={() => void reconcile()}>保存核对结果</button></Tooltip><Tooltip label="取消核对" description={busy ? '正在保存或导出，请稍候；完成后才能关闭表单。' : '放弃当前表单，不修改账本或释放预算占用。'}><button className="btn" disabled={busy} onClick={() => choose('')}>取消核对</button></Tooltip></div>
    </fieldset>}
    </SettingsDisclosure>
  </section>;
}
