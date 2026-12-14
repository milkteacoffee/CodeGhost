import { Select } from './ui/Select';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button } from './ui/Button';
import { Input, Textarea } from './ui/Input';
import { createPortal } from 'react-dom';
import { open } from '@tauri-apps/plugin-dialog';
import { useAppState } from '../store/store';
import { scheduledTaskStore } from '../api/scheduledTaskStore';
import { localTaskTimeZone, validateScheduledTaskDraft, type ScheduledTask, type ScheduledTaskDraft, type TaskSchedule } from '../api/scheduledTaskTypes';
import { getConfiguredModels, getConfiguredProviderIds, getProviderOverride } from '../api/providerConfig';
import { providerById } from '../data/providers';
import { isTauri, listConfiguredProviders } from '../api/keyring';
import { generationOnlyModelNotice } from '../api/modelOutput';
import { authorizeWorkspace } from '../api/workspace';
import { useDialogFocus } from './useDialogFocus';
import { I } from './Icons';
import '../styles/scheduled-tasks.css';

export interface ScheduledTaskSeed { prompt: string; workspace: string; providerId: string; model: string }

interface TaskModelChoice { providerId: string; model: string; label: string }
function localDateInput(timestamp: number): string {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ScheduledTaskEditor({ task, seed, onClose }: { task?: ScheduledTask; seed?: ScheduledTaskSeed; onClose: () => void }) {
  const defaults = useAppState(['providerId', 'model', 'workspacePath', 'defaultWorkspacePath']);
  const [name, setName] = useState(task?.name ?? '');
  const [prompt, setPrompt] = useState(task?.prompt ?? seed?.prompt ?? '');
  const [workspace, setWorkspace] = useState(task?.workspace ?? seed?.workspace ?? (defaults.workspacePath || defaults.defaultWorkspacePath || ''));
  const [modelValue, setModelValue] = useState(JSON.stringify([task?.providerId ?? seed?.providerId ?? defaults.providerId, task?.model ?? seed?.model ?? defaults.model]));
  const [models, setModels] = useState<TaskModelChoice[]>([]);
  const [kind, setKind] = useState<TaskSchedule['kind']>(task?.schedule.kind ?? 'daily');
  const [time, setTime] = useState(task?.schedule.kind !== 'once' ? task?.schedule.time ?? '09:00' : '09:00');
  const [weekday, setWeekday] = useState(task?.schedule.kind === 'weekly' ? task.schedule.weekday : 1);
  const [openedAt] = useState(Date.now);
  const [at, setAt] = useState(() => localDateInput(task?.schedule.kind === 'once' ? task.schedule.at : openedAt + 3600_000));
  const [allowWrite, setAllowWrite] = useState(task?.allowWrite ?? false);
  const [budget, setBudget] = useState(String(task?.budget ?? 1));
  const [timeoutMinutes, setTimeoutMinutes] = useState(String(task?.timeoutMinutes ?? 10));
  const [consent, setConsent] = useState(false);
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const settingsId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { if (!busy) { onClose(); } };
  const ref = useDialogFocus<HTMLDivElement>(true, close);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const ids = await listConfiguredProviders(getConfiguredProviderIds());
      const choices = ids.flatMap(providerId => {
        const override = getProviderOverride(providerId);
        if (override.enabled === false) { return []; }
        return getConfiguredModels(providerById(providerId)).filter(model => !generationOnlyModelNotice(providerId, model))
          .map(model => ({ providerId, model, label: (override.displayName || providerById(providerId).name) + ' · ' + model }));
      });
      if (!cancelled) { setModels(choices); }
    };
    void load().catch(() => { if (!cancelled) { setError('无法读取已连接模型，请先检查设置中的模型连接'); } });
    return () => { cancelled = true; };
  }, []);
  const chooseWorkspace = async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: '选择定时任务项目目录' });
      if (typeof selected === 'string') { setWorkspace(selected); setConsent(false); }
    } catch { setError('无法打开目录选择器，请填写绝对路径或在桌面端重试'); }
  };
  const selected = models.find(model => JSON.stringify([model.providerId, model.model]) === modelValue);
  const coreReady = Boolean(name.trim() && prompt.trim() && (kind === 'once'
    ? new Date(at).getTime() > openedAt : /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)));
  const settingsHint = !workspace.trim() ? '需选择目录' : !selected ? '需选择模型' : '';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !consent || !coreReady) { return; }
    setBusy(true); setError('');
    try {
      if (!selected) { throw new Error('请先在设置中连接模型，再选择本任务使用的模型'); }
      const schedule: TaskSchedule = kind === 'once' ? { kind, at: new Date(at).getTime() }
        : kind === 'weekly' ? { kind, time, weekday } : { kind, time };
      const draft: ScheduledTaskDraft = { name: name.trim(), prompt: prompt.trim(), workspace: workspace.trim(),
        providerId: selected.providerId, model: selected.model, schedule, allowWrite,
        budget: Number(budget), timeoutMinutes: Number(timeoutMinutes) };
      validateScheduledTaskDraft(draft);
      if (draft.budget < 0.0001) { throw new Error('每次预算至少为 ¥0.0001'); }
      if (isTauri()) { draft.workspace = (await authorizeWorkspace(draft.workspace)).path; }
      await scheduledTaskStore.save(draft, task?.id);
      onClose();
    } catch (failure) { setSettingsExpanded(true); setError(failure instanceof Error ? failure.message : '保存定时任务失败'); }
    finally { setBusy(false); }
  };
  return createPortal(<div className="scheduled-modal-bg fixed inset-0 flex items-center justify-center p-6" onMouseDown={event => { if (event.target === event.currentTarget) { close(); } }}>
    <div className="scheduled-editor w-full max-w-2xl" role="dialog" aria-modal="true" aria-labelledby="scheduled-editor-title" ref={ref}>
      <header><h2 id="scheduled-editor-title">{task ? '编辑定时任务' : '新建定时任务'}</h2>
        <button type="button" className="icon-btn" aria-label="关闭定时任务编辑" onClick={close} disabled={busy}><I name="i-x" size={18} /></button></header>
      <form noValidate onSubmit={event => void submit(event)} onChange={() => setConsent(false)} aria-busy={busy}>
        <div className="scheduled-fields flex flex-col space-y-6">
          <div className="scheduled-core flex flex-col space-y-6">
            <label className="scheduled-field">任务名称<Input className="scheduled-name-input h-10" data-dialog-initial required maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="例如：每天检查项目风险" /></label>
            <label className="scheduled-field scheduled-instruction">Agent 指令<Textarea aria-label="Agent 指令" className="scheduled-prompt-input h-40 resize-none" required rows={6} maxLength={12000} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="描述要完成的工作、执行范围和期望结果…" /></label>
            <section className="scheduled-timing" aria-label="执行时间设置">
              <span className="scheduled-field-label" id="scheduled-time-label">执行时间</span>
              <div className="scheduled-time-row flex gap-4">
                <div className="scheduled-repeat flex w-1/2 min-w-0 gap-2">
                <Select aria-label="重复方式" value={kind} onChange={event => { setKind(event.target.value as TaskSchedule['kind']); setConsent(false); }}>
                  <option value="daily">每天</option><option value="weekly">每周</option><option value="once">仅一次</option></Select>
                {kind === 'weekly' && <Select aria-label="星期" value={weekday} onChange={event => { setWeekday(Number(event.target.value)); setConsent(false); }}>{['日', '一', '二', '三', '四', '五', '六'].map((day, index) => <option key={day} value={index}>周{day}</option>)}</Select>}
                </div>
                {kind === 'once' ? <Input className="w-1/2" aria-label="执行日期" type="datetime-local" required value={at} onChange={event => setAt(event.target.value)} />
                  : <Input className="w-1/2" aria-labelledby="scheduled-time-label" type="time" required value={time} onChange={event => setTime(event.target.value)} />}
              </div>
              <p className="scheduled-help">本机时区 {localTaskTimeZone()} · 应用运行时执行，错过不补跑。</p>
            </section>
          </div>
          <section className="scheduled-settings">
            <button type="button" className="scheduled-settings-toggle" aria-expanded={settingsExpanded} aria-controls={settingsId} onClick={() => setSettingsExpanded(value => !value)}>
              <I name="i-sliders" size={15} /><span>高级执行设置</span>{settingsHint && <span className="scheduled-settings-hint">{settingsHint}</span>}<I name="i-chev-d" size={14} />
            </button>
            <div className="scheduled-settings-content grid-cols-2" id={settingsId} hidden={!settingsExpanded}>
              <div className="scheduled-field"><label htmlFor={settingsId + '-path'}>项目目录</label><div className="scheduled-path"><Input id={settingsId + '-path'} required value={workspace} onChange={event => setWorkspace(event.target.value)} placeholder="选择任务可访问的文件夹" />
                <Button variant="secondary" onClick={() => void chooseWorkspace()}>选择</Button></div></div>
              <label className="scheduled-field">执行模型<Select aria-label="执行模型" required value={selected ? modelValue : ''} onChange={event => { setModelValue(event.target.value); setConsent(false); }}>
                <option value="" disabled>{models.length ? '请选择模型' : '请先在设置中连接模型'}</option>
                {models.map(model => <option key={JSON.stringify([model.providerId, model.model])} value={JSON.stringify([model.providerId, model.model])}>{model.label}</option>)}</Select></label>
              <div className="scheduled-form-row col-span-2"><label className="scheduled-field">每次预算（¥）<Input required type="number" min="0.0001" max="10000" step="any" value={budget} onChange={event => setBudget(event.target.value)} /></label>
                <label className="scheduled-field">最长运行（分钟）<Input required type="number" min="1" max="60" step="1" value={timeoutMinutes} onChange={event => setTimeoutMinutes(event.target.value)} /></label></div>
              <label className="scheduled-check col-span-2"><input type="checkbox" checked={allowWrite} onChange={event => setAllowWrite(event.target.checked)} />允许修改项目文件（默认只读，需确认的高风险操作仍会拒绝）</label>
              <p className="scheduled-help col-span-2">独立会话执行，不切走当前对话。沿用故障切换、全局预算与安全规则；每次最多 12 轮，失败后暂停。电脑睡眠时不执行。计费依赖模型单价，预算不是上游费用保证。</p>
            </div>
          </section>
          <label className="scheduled-check scheduled-consent"><input type="checkbox" checked={consent} onChange={event => { event.stopPropagation(); setConsent(event.target.checked); }} />我授权按此计划访问项目目录并调用所选模型，理解可能产生费用及数据发送。</label>
          {error && <p className="scheduled-error" role="alert">{error}</p>}
        </div>
        <footer><Button variant="ghost" disabled={busy} onClick={close}>取消</Button><Button type="submit" variant="primary" disabled={busy || !consent || !coreReady || !selected || !workspace.trim()}>{busy ? '正在保存…' : task ? '保存并启用' : '创建并启用'}</Button></footer>
      </form>
    </div>
  </div>, document.getElementById('app') ?? document.body);
}
