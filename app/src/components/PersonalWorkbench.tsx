import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { annualCodingMarkdown, readAnnualCoding } from '../api/annualCoding';
import { parseUsageLedger, USAGE_LEDGER_KEY } from '../api/usageLedger';
import { persistentStorage, readPersistentItem, subscribePersistence } from '../api/persistentKv';
import { calendarNotices, workbenchDay } from '../api/workbenchCalendar';
import { celebrateWithCompanion, clearCompletedTodos, parseWorkbench,
  setWorkbenchCelebrations, toggleWorkbenchTodo, workbenchSnapshot, WORKBENCH_KEY } from '../api/workbenchState';
import { useDialogFocus } from './useDialogFocus';
import { I } from './Icons';
import { CodeGhostSprite } from './CodeGhostSprite';
import { readCompanionAppearance } from '../data/companionAppearance';

/** 按需打开年度与节日，旧待办只在折叠区域保留，不订阅会话流或创建第二份任务清单。 */
export function PersonalWorkbench({ initialYear, onClose }: { initialYear?: number; onClose: () => void }) {
  const now = new Date();
  const [year, setYear] = useState(initialYear ?? now.getFullYear());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [todosCopied, setTodosCopied] = useState(false);
  const [petReply, setPetReply] = useState('');
  const [appearance] = useState(() => readCompanionAppearance(localStorage));
  const ref = useDialogFocus<HTMLElement>(true, onClose);
  const raw = useSyncExternalStore(subscribePersistence, workbenchSnapshot);
  const ledgerRaw = useSyncExternalStore(subscribePersistence, () => persistentStorage.getItem(USAGE_LEDGER_KEY));
  useEffect(() => {
    let active = true;
    void Promise.all([readPersistentItem(WORKBENCH_KEY), readPersistentItem(USAGE_LEDGER_KEY)])
      .catch(failure => { if (active) { setError(String(failure)); } });
    return () => { active = false; };
  }, []);
  const preferences = useMemo(() => {
    try { return { preferences: parseWorkbench(raw), failure: '' }; }
    catch { return { preferences: undefined, failure: '年度与节日偏好读取失败；原数据已保留' }; }
  }, [raw]);
  const statistics = useMemo(() => {
    let annualFailure = '';
    let annual: ReturnType<typeof readAnnualCoding> = { years: [], unavailable: false, interrupted: false };
    try {
      annual = readAnnualCoding(parseUsageLedger(ledgerRaw));
      if (annual.unavailable) { annualFailure = '年度概要不可用，原值已保留；仅暂停年度累计，合法用量明细和费用预算仍照常处理。'; }
    } catch { annualFailure = '用量账本读取失败，原数据已保留；此状态不能当作零消耗。'; }
    return { annualFailure, years: annual.years, interrupted: annual.interrupted };
  }, [ledgerRaw]);
  const data = { ...preferences, ...statistics };
  const report = data.years?.find(item => item.year === year);
  const years = [...new Set([now.getFullYear(), now.getFullYear() - 1, ...(data.years?.map(item => item.year) ?? [])])]
    .sort((left, right) => right - left);
  const holidays = calendarNotices(now, false);
  const execute = async (operation: () => Promise<unknown>) => {
    setSaving(true); setError('');
    try { await operation(); } catch (failure) { setError(failure instanceof Error ? failure.message : '保存失败'); }
    finally { setSaving(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(annualCodingMarkdown(year, report)); setCopied(true); }
    catch { setError('复制失败，请手动选择年度回顾文字复制'); }
  };
  const copyTodos = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ version: 1, todos: data.preferences?.todos }, null, 2));
      setTodosCopied(true);
    } catch { setError('旧待办复制失败，请检查剪贴板权限后重试'); }
  };
  return <div className="modal-mask personal-workbench-mask" onClick={onClose}>
    <section className="personal-workbench" role="dialog" aria-modal="true" aria-labelledby="personal-workbench-title"
      ref={ref} tabIndex={-1} onClick={event => event.stopPropagation()}>
      <header><div><p className="workbench-eyebrow">{workbenchDay(now)} · 只在本机</p>
        <h1 id="personal-workbench-title">年度回顾与节日</h1><p>安静记录协作足迹，需要时再来看看。</p></div>
        <button className="icon-btn" type="button" aria-label="关闭年度回顾" onClick={onClose}><I name="i-x" size={18} /></button>
      </header>
      {(error || data.failure) && <p className="hint" role="alert">{error || data.failure}；原数据保留，请检查后重试。</p>}
      <div className="personal-workbench-grid">
        <section className="workbench-card workbench-year" aria-labelledby="workbench-year-title">
          <div className="workbench-section-title"><h2 id="workbench-year-title">{year} {year === now.getFullYear() ? '编码足迹 · 进行中' : '年度编码回顾'}</h2>
            <select aria-label="年度回顾年份" value={year} onChange={event => { setYear(Number(event.target.value)); setCopied(false); }}>
              {years.map(value => <option value={value} key={value}>{value} 年</option>)}
            </select></div>
          {data.annualFailure ? <p role="alert">{data.annualFailure}</p> : report ? <><div className="workbench-metrics">
            <div><strong>{report.days.length}</strong><span>活跃协作日</span></div>
            <div><strong>{report.requests}</strong><span>开发相关请求</span></div>
            <div><strong>{(report.inputTokens + report.outputTokens).toLocaleString()}</strong><span>已记录 Token</span></div>
          </div>
          <div className="workbench-months" role="img" aria-label={`${year}年每月开发协作请求分布`}>
            {report.months.map((count, index) => <div key={index} title={`${index + 1}月：${count} 次请求`}>
              <span style={{ height: `${count ? Math.max(4, count / Math.max(...report.months, 1) * 72) : 0}px` }} />
              <small>{index + 1}</small></div>)}
          </div>
          <p>你和 CodeGhost 留下了 {report.days.length} 天协作足迹。每一步都算数，也要给休息留些位置。</p>
          <p className="sub">{report.partial ? '仅有部分本地记录，不能当作完整年度数据。' : '仅覆盖本机已记录活动。'}
            请求不等于完成任务、工时、提交数或代码行数。已定价记录 ¥{report.cost.toFixed(2)}，另有 {report.unpriced} 次未定价、{report.estimated} 次含估算；不是年度总消费。</p></>
            : <p className="workbench-empty">本机没有 {year} 年的编码协作记录，这不代表你没有编码。后续会保留轻量年度概要；已过期的旧数据不会补造。</p>}
          {data.interrupted && !data.annualFailure && <p className="sub" role="status">年度累计曾暂停，概要可能不完整；用量明细继续记录，未补造缺失年度数据。</p>}
          <button className="btn" type="button" disabled={!!data.annualFailure} onClick={() => void copy()}>{copied ? '已复制年度回顾' : '复制年度回顾'}</button>
        </section>
        <section className="workbench-card" aria-labelledby="workbench-calendar-title">
          <div className="workbench-pet" aria-hidden="true"><CodeGhostSprite phase="idle" motion={false}
            character={appearance.character} accessory={appearance.accessory} /></div>
          <h2 id="workbench-calendar-title">和精灵一起过节</h2>
          <p>1 月 1 日 · 回顾上一年的编码足迹<br />10 月 24 日 · 程序员节，记得给自己放放假</p>
          {holidays.map(item => <div className="workbench-holiday" key={item.id}><strong>{item.title}</strong><p>{item.speech}</p>
            <button className="btn" type="button" onClick={() => {
              celebrateWithCompanion(item, true);
              setPetReply(item.kind === 'annual' ? '一起回顾走过的路，下一年也继续陪你。' : '收到！先伸展一下，今天也可以早点收工。');
              if (item.kind === 'annual') { setYear(item.year); }
            }}>和精灵{item.kind === 'annual' ? '一起回顾' : '伸个懒腰'}</button></div>)}
          {petReply && <p role="status">{petReply}</p>}
          {!holidays.length && <p className="sub">节日当天再送上问候，平时安静陪你工作。</p>}
          <label className="workbench-notification-toggle"><input type="checkbox" checked={data.preferences?.celebrations ?? false}
            disabled={saving || !data.preferences} onChange={event => void execute(() => setWorkbenchCelebrations(event.target.checked))} />
            年度回顾与节日自动提醒</label>
          <p className="sub">按设备本地日期，每年每项只自动提示一次。忙碌时延后；关闭应用时不会在后台运行，下次打开可补看已有年度回顾。</p>
        </section>
      </div>
      {!!data.preferences?.todos.length && <details className="workbench-legacy">
        <summary>以前的待办（{data.preferences.todos.length}）</summary>
        <p className="sub">原有记录继续保留，可查看或复制；不会自动交给 Agent 执行。</p>
        <ul className="workbench-todos">{data.preferences.todos.map(item => <li key={item.id}>
          <label><input type="checkbox" checked={item.done} disabled={saving}
            onChange={event => void execute(() => toggleWorkbenchTodo(item.id, event.target.checked))} />
            <span className={item.done ? 'is-complete' : ''}>{item.text}</span></label><small>{item.day}</small>
        </li>)}</ul>
        <button className="btn" type="button" onClick={() => void copyTodos()}>{todosCopied ? '已复制旧待办' : '复制旧待办'}</button>
        <button className="btn" type="button" disabled={saving || !data.preferences.todos.some(item => item.done)}
          onClick={() => void execute(clearCompletedTodos)}>清理已完成</button>
      </details>}
      <footer>仅使用本机概要，不额外请求模型。详细用量仍保留60天；升级前缺失的年度数据不会补造。</footer>
    </section>
  </div>;
}
