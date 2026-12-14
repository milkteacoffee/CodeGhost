import { useEffect, useState } from 'react';
import { Tooltip } from './Tooltip';
import { SettingsDisclosure } from './SettingsDisclosure';
import { parseUsageBudget, saveGlobalUsageBudget, USAGE_BUDGET_KEY } from '../api/usageBudget';
import { persistentStorage, subscribePersistence } from '../api/persistentKv';
import { readCachedSharedUsageBudget } from '../api/usageReservations';
import { evaluateSharedUsageBudget } from '../api/usageReservationBalance';
import { UsageReservationsPanel } from './UsageReservationsPanel';

function readDraft() {
  try {
    const config = parseUsageBudget(persistentStorage.getItem(USAGE_BUDGET_KEY));
    return { daily: config.daily?.toString() ?? '', monthly: config.monthly?.toString() ?? '', task: config.task?.toString() ?? '', error: '' };
  } catch { return { daily: '', monthly: '', task: '', error: '花费上限设置损坏，原内容已保留；请先处理存储问题，不能当作不设上限。' }; }
}

export function UsageBudgetSettings() {
  const [draft, setDraft] = useState(readDraft);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [, refresh] = useState(0);
  useEffect(() => subscribePersistence(() => refresh(value => value + 1)), []);
  let rows: ReturnType<typeof evaluateSharedUsageBudget> = [];
  let error = draft.error;
  let hasBudget = false;
  try { const { budget, ledger, state } = readCachedSharedUsageBudget(); rows = evaluateSharedUsageBudget(budget, ledger, state); hasBudget = budget.daily !== undefined || budget.monthly !== undefined || budget.task !== undefined; }
  catch { error ||= '花费上限状态不可用，请检查本地存储；已设置上限时读取失败会暂停请求。'; }
  const save = async () => {
    if (saving || error) return;
    setMessage('');
    try {
      setSaving(true);
      await saveGlobalUsageBudget(draft.daily, draft.monthly, draft.task);
      setMessage('花费上限已保存。下次请求前生效，正在进行的请求不会撤回。');
    } catch { setMessage('保存失败：请输入非负有限金额，并检查存储告警；未确认持久化成功。'); }
    finally { setSaving(false); }
  };
  const renderStatus = (row: (typeof rows)[number]) => <p className={row.blocked || row.unavailable ? 'is-blocked' : row.near ? 'is-near' : ''} key={row.scope}>
      {row.scope === 'daily' ? '今天已记录' : '本月已记录'} ¥{row.spent.toFixed(4)} / {row.limit === undefined ? '不设上限' : `¥${row.limit.toFixed(4)}`}
      {row.reserved > 0 ? ` · 另有预占 ¥${row.reserved.toFixed(6)}` : ''}
      {row.blocked ? ' · 已到上限，暂停新请求' : row.unavailable ? row.incomplete ? ' · 历史金额缺失，暂停新请求' : ' · 存在未确认费用，暂停新请求' : row.near ? ' · 快到上限' : ''}
      {row.incomplete ? ' · 旧版淘汰记录没有金额汇总，已知金额不是完整花费' : ''}
      {row.unpriced > 0 ? ` · ${row.unpriced} 次没有价格，实际花费可能更高` : ''}
    </p>;
  const paused = rows.some(row => row.blocked || row.unavailable);
  const near = rows.some(row => row.near);
  return <section className="usage-budget" aria-label="花费上限">
    {error && <p className="usage-feedback" role="alert">{error}</p>}
    <SettingsDisclosure label="花费上限" icon="i-sliders" summary={paused ? '已暂停新请求' : near ? '接近上限' : hasBudget ? '已设置上限' : '未设置'}>
    <p className="usage-note">留空不设上限；每天/月填0暂停，每个任务填0询问。</p>
    <div className="usage-budget-fields">{(['daily', 'monthly', 'task'] as const).map(key => <label key={key}>
      <span>{key === 'daily' ? '每天花费上限（元）' : key === 'monthly' ? '每月花费上限（元）' : '每个任务花费上限（元）'}</span>
      <input type="text" inputMode="decimal" value={draft[key]} disabled={saving || !!error}
        placeholder="留空表示不设上限" title="非负金额；0会暂停或询问"
        onChange={event => setDraft(value => ({ ...value, [key]: event.target.value }))} />
    </label>)}</div>
    <div className="usage-budget-actions"><Tooltip label="保存花费上限" description="保存每天、每月和每个任务的花费上限。">
      <button type="button" className="btn primary" disabled={saving || !!error} onClick={() => void save()}>{saving ? '保存中…' : '保存花费上限'}</button>
    </Tooltip></div>
    {message && <p className="usage-feedback" role="status">{message}</p>}
    <div className="usage-budget-status">{rows.map(renderStatus)}</div>
    <details className="usage-details"><summary>上限怎么生效</summary>
      <p>留空表示不设上限。每天或每月填0，会暂停新的付费请求。已记录金额与正在处理的预占共同占用额度；有限额时缺少价格、未确认费用或无法估算的输入会暂停请求。这不是厂商账单的硬上限。</p>
      <p>预算金额包含当前明细与本版保存的淘汰日汇总，明细被淘汰不会释放已用额度；用途和会话明细仍可能不完整。旧版已淘汰而未保留汇总的金额无法追回；设有日/月上限时会暂停新请求，请恢复完整记录，或明确取消日/月上限后保存。更换模型、重启或继续记账不会把缺失金额变成零。</p>
      <p>同一任务的 GUI/CLI 续做和各模型阶段共用稳定任务编号及已占用额度；预占不足也要先续额。填0会每次询问；无人值守默认停止。文本输入按体积估计预占并限制输出 token；失败、取消或缺失用量不会自动释放。实际用量超过预占会完整保留，不截断费用。</p>
      <p>媒体与未保存配置探测没有可靠的本地费用上界，设置有限额时会明确阻断；已在途请求不能撤回。价格和倍率仅代表本地配置，隐藏推理、供应商计费规则和实际账单仍需对账。</p>
    </details>
    </SettingsDisclosure>
    {paused && <p className="usage-feedback" role="status">花费上限已暂停新请求，展开“花费上限”查看原因。</p>}
    <UsageReservationsPanel />
  </section>;
}
