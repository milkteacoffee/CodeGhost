import { CalendarDays, NotebookPen } from 'lucide-react';
import { SettingLabel } from './SettingLabel';
import { useEffect, useState } from 'react';
import { HelpDetails } from './HelpDetails';
import { dailyMemoryEnabled, deleteDailyMemory, readDailyMemories, setDailyMemoryEnabled,
  DAILY_MEMORY_DAYS, DAILY_MEMORY_LIMIT, type DailyMemory } from '../api/dailyMemory';
import { newProjectMemory, saveProjectMemory } from '../api/projectMemory';
import { newUserMemory, saveUserMemory } from '../api/userMemory';
import { BoundedSelect } from './BoundedSelect';

export function DailyMemorySettings({ workspacePath, onSaved }: { workspacePath: string; onSaved: () => void }) {
  const [enabled, setEnabled] = useState(dailyMemoryEnabled);
  const [entries, setEntries] = useState<DailyMemory[]>([]);
  const [day, setDay] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState('');
  const [draft, setDraft] = useState<{ title: string; content: string; personal: boolean }>();
  const refresh = async () => { setEntries(await readDailyMemories(workspacePath)); };
  useEffect(() => {
    let active = true;
    setEntries([]); setDay(''); setDraft(undefined); setError(''); setNotice('');
    if (workspacePath) {
      void readDailyMemories(workspacePath).then(items => { if (active) { setEntries(items); } })
        .catch(failure => { if (active) { setError(String(failure)); } });
    }
    return () => { active = false; };
  }, [workspacePath]);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '记忆操作失败'); }
    finally { setBusy(false); }
  };
  const days = [...new Set(entries.map(entry => entry.day))].sort().reverse();
  const selectedDay = day || days[0] || '';
  const visible = entries.filter(entry => entry.day === selectedDay).slice().reverse();
  const savePermanent = async () => {
    if (!draft) { return; }
    const result = draft.personal
      ? await saveUserMemory({ ...newUserMemory(), title: draft.title, content: draft.content }, null)
      : await saveProjectMemory(workspacePath, { ...newProjectMemory(), title: draft.title, content: draft.content });
    if (!result.ok) { throw new Error(result.message); }
    setDraft(undefined); setNotice('永久记忆已保存；后续任务按预算读取，不会整库注入。'); onSaved();
  };
  return <section className="daily-memory-settings" aria-label="永久与单日记忆管理">
    <div className="settings-section-head custom-skills-head"><div><div className="lbl">永久与单日记忆</div>
      </div></div>
    <div className="set-row"><label className="grow" htmlFor="daily-memory-enabled"><SettingLabel icon={NotebookPen}>自动记录单日记忆</SettingLabel>
      </label>
      <input id="daily-memory-enabled" aria-label="自动记录单日记忆" type="checkbox" checked={enabled} disabled={busy} onChange={event => {
        const next = event.target.checked;
        void perform(async () => { await setDailyMemoryEnabled(next); setEnabled(next); });
      }} /></div>
    <HelpDetails label="记忆规则"><p>会话自动保存，长对话滚动压缩；永久记忆长期保留。单日记忆只保存任务摘录，不额外请求模型；关闭开关会同时停止记录和自动召回。</p><p className="sub">自动保存最多 {DAILY_MEMORY_DAYS} 天、全机 {DAILY_MEMORY_LIMIT} 条摘录，超出后优先清理旧项；原会话不受影响。选中旧日期只查看，不自动发给模型。记忆注入会占输入 Token，自动注入总上限 6000 字符；召回状态见对话的上下文用量。</p></HelpDetails>
    {!workspacePath ? <div className="settings-empty">选择会话工作区后查看该目录的单日记忆；不同目录不会混用。</div> : <>
      <div className="set-row"><label className="grow settings-field-inline"><SettingLabel icon={CalendarDays}>查看日期</SettingLabel><BoundedSelect aria-label="单日记忆日期" value={selectedDay} disabled={busy || !days.length} onChange={event => setDay(event.target.value)}>
        {!days.length && <option value="">暂无记录</option>}{days.map(value => <option key={value} value={value}>{value}</option>)}
      </BoundedSelect></label><button className="btn" type="button" disabled={busy} onClick={() => void perform(refresh)}>刷新记录</button></div>
      <div className="custom-skill-list">{visible.slice(0, 20).map(entry => <details className="custom-skill-card" key={entry.id}>
        <summary>{entry.day} · {new Date(entry.updatedAt).toLocaleTimeString('zh-CN')} · {entry.text.split('\n')[0].slice(0, 64)}</summary>
        <pre className="daily-memory-text">{entry.text}</pre><div className="settings-actions">
          <button className="btn" type="button" disabled={busy} onClick={() => {
            setDraft({ title: '', content: '', personal: false }); setNotice('请填写长期有效的明确约定，不要把一次性过程或未经验证的回复直接永久保存。');
          }}>整理为永久记忆</button>
          <button className="btn" type="button" disabled={busy} onClick={() => {
            if (deleting !== entry.id) { setDeleting(entry.id); return; }
            void perform(async () => { await deleteDailyMemory(entry); setDeleting(''); await refresh(); });
          }}>{deleting === entry.id ? '确认删除此条' : '删除摘录'}</button>
        </div></details>)}</div>
      <p className="sub">当前日期 {visible.length} 条，最多展示最近 20 条；删除日记不会删除会话或永久记忆。</p>
    </>}
    {draft && <div className="custom-skill-card"><div className="lbl">确认永久记忆</div>
      <input aria-label="新永久记忆标题" maxLength={80} placeholder="标题" value={draft.title} disabled={busy} onChange={event => setDraft({ ...draft, title: event.target.value })} />
      <textarea aria-label="新永久记忆正文" rows={3} maxLength={draft.personal ? 600 : 2000} placeholder="仅填写长期有效的已确认约定" value={draft.content} disabled={busy} onChange={event => setDraft({ ...draft, content: event.target.value })} />
      <label><input type="checkbox" checked={draft.personal} disabled={busy} onChange={event => setDraft({ ...draft, personal: event.target.checked })} />跨项目个人记忆（不勾选仅当前项目）</label>
      <div className="settings-actions"><button className="btn" type="button" disabled={busy || !draft.title.trim() || !draft.content.trim()} onClick={() => void perform(savePermanent)}>确认保存永久记忆</button>
        <button className="btn" type="button" disabled={busy} onClick={() => setDraft(undefined)}>取消</button></div></div>}
    {notice && <div className="hint" role="status">{notice}</div>}{error && <div className="hint" role="alert">{error}。未覆盖原记录，可刷新后重试。</div>}
  </section>;
}
