import { useState } from 'react';
import { Check, Copy, Eye, Trash2 } from 'lucide-react';
import { compareExchangePersistentItem, readPersistentItem } from '../api/persistentKv';
import { eligible, reviseStudy, studyFields, studyLabels, studyOptions, studyRows, studySummary, STUDY_KEY, type StudyRow } from '../api/reuseStudy';
import { BoundedSelect } from './BoundedSelect';
import { SettingsDisclosure } from './SettingsDisclosure';
import { Tooltip } from './Tooltip';

const empty: StudyRow = { source: 'other', first: 'pending', second: 'pending', failure: 'none', rework: 'none', followup: 'pending', since: null };

export function ReuseStudy() {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<{ raw: string | null; rows: StudyRow[] }>();
  const [index, setIndex] = useState(0);
  const [draft, setDraft] = useState(empty);
  const [consent, setConsent] = useState(false);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const select = (rows: StudyRow[], position: number) => {
    setDraft(rows[position] ?? empty); setIndex(position); setPreview(''); setConsent(false); setNotice('');
  };
  async function load() {
    setBusy(true); setSnapshot(undefined); setNotice('');
    try {
      const raw = await readPersistentItem(STUDY_KEY);
      const rows = studyRows(raw);
      setSnapshot({ raw, rows }); select(rows, rows.length);
    } catch { setNotice('无法读取本机记录，原数据已保留。'); }
    finally { setBusy(false); }
  }
  async function update(remove: boolean) {
    if (!snapshot || busy || (remove && !window.confirm('删除这份本地记录？'))) return;
    setBusy(true); setPreview(''); setNotice('');
    try {
      const raw = reviseStudy(snapshot.raw, index, remove ? null : draft, consent);
      const result = await compareExchangePersistentItem(STUDY_KEY, snapshot.raw, raw);
      if (!result.swapped) { setNotice('记录已由其他窗口修改，请重新读取。'); return; }
      const rows = studyRows(raw);
      setSnapshot({ raw, rows }); select(rows, rows.length);
      setNotice(remove ? '本机记录已删除。' : '已保存到本机。');
    } catch { setNotice('保存失败，请核对观察期和本机存储。'); }
    finally { setBusy(false); }
  }
  async function exportPreview(copy: boolean) {
    if (!snapshot || busy) return;
    setBusy(true); setNotice('');
    try {
      const raw = await readPersistentItem(STUDY_KEY);
      if (raw !== snapshot.raw) { setPreview(''); setNotice('记录已变化，请重新读取。'); return; }
      const text = JSON.stringify(studySummary(raw), null, 2);
      if (copy && text === preview) {
        await navigator.clipboard.writeText(text); setNotice('已复制汇总。');
      } else setPreview(text);
    } catch { setNotice('读取或复制失败，请检查本机权限。'); }
    finally { setBusy(false); }
  }
  return <SettingsDisclosure label="复用回访" summary="自愿 · 仅本机" open={open} onOpenChange={value => {
    setOpen(value);
    if (value && !snapshot && !busy) void load();
  }}>
    <fieldset disabled={busy} className="reuse-study">
      {snapshot && <>
        <div className="reuse-study-actions">
          <BoundedSelect aria-label="选择回访记录" value={String(index)} onChange={event => select(snapshot.rows, Number(event.target.value))}>
            {snapshot.rows.map((row, i) => <option key={i} value={String(i)}>#{i+1} · {studyOptions.source[row.source]} · {row.since === null ? '未完成' : new Date(row.since).toLocaleDateString()}</option>)}
            <option value={String(snapshot.rows.length)}>新增记录</option>
          </BoundedSelect>
          {index < snapshot.rows.length && <Tooltip label="删除本机记录"><button type="button" aria-label="删除本机记录" className="icon-btn" onClick={() => void update(true)}><Trash2 size={15} /></button></Tooltip>}
        </div>
        <div className="reuse-study-fields">
          {studyFields.map(field => <div key={field} className="feedback-field">
            <span>{studyLabels[field]}</span>
            <BoundedSelect aria-label={studyLabels[field]} value={draft[field]}
              disabled={busy || (field === 'second' && draft.first !== 'done') || (field === 'followup' && !eligible(draft, Date.now()))}
              onChange={event => {
                const value = event.target.value;
                setDraft(previous => ({ ...previous, [field]: value, ...(field === 'first' && value === 'pending'
                  ? { second: 'pending', followup: 'pending' } : {}) }));
                setPreview(''); setConsent(false); setNotice('');
              }}>
              {Object.entries(studyOptions[field]).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
            </BoundedSelect>
          </div>)}
        </div>
        <label className="feedback-consent">
          <input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
          <span className="feedback-consent-check" aria-hidden="true">{consent && <Check size={12} />}</span>
          <span>本人同意将本次选项和首次完成登记时间仅保存在本机，不随反馈发送。</span>
        </label>
      </>}
      <div className="reuse-study-actions">
        {snapshot && <button type="button" className="btn" disabled={!consent || busy} onClick={() => void update(false)}>保存回访</button>}
        <button type="button" className="btn" onClick={() => void load()}>重新读取</button>
        {!!snapshot?.rows.length && <button type="button" className="btn" onClick={() => void exportPreview(false)}><Eye size={14} />预览已存汇总</button>}
        {preview && <Tooltip label="复制汇总"><button type="button" className="icon-btn" aria-label="复制汇总" onClick={() => void exportPreview(true)}><Copy size={15} /></button></Tooltip>}
      </div>
      {preview && <pre className="reuse-study-preview" tabIndex={0}>{preview}</pre>}
    </fieldset>
    {notice && <p role="status" className="feedback-help">{notice}</p>}
  </SettingsDisclosure>;
}
