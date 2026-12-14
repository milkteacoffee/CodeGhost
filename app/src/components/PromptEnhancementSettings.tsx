import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import { BoundedSelect } from './BoundedSelect';
import { SettingsDisclosure } from './SettingsDisclosure';
import { SettingRow } from './SettingRow';
import { Switch } from './ui/Switch';
import { DEFAULT_ENHANCEMENT_TEMPLATE } from '../api/promptEnhancement';
import { readPromptEnhancementSettings, savePromptEnhancementSettings,
  type PromptEnhancementSettings } from '../api/promptEnhancementSettings';
import './prompt-enhancer.css';
import { MODEL_AUTO_SAVE_DELAY_MS, useAutoSave, type SaveLeaveGuard } from './useAutoSave';
import { AutoSaveIndicator } from './AutoSaveIndicator';

export interface EnhancementProvider { id: string; name: string; models: Array<{ id: string }>; enabled?: boolean; hasKey?: boolean }
const SETTINGS_CHANGED = 'codeghost:enhancement-settings-changed';
export type SaveEnhancementSettings = (next: PromptEnhancementSettings, expected: PromptEnhancementSettings) => Promise<PromptEnhancementSettings>;

function useEnhancementSettings(props: { value?: PromptEnhancementSettings; saveSettings?: SaveEnhancementSettings; onBeforeLeave?: SaveLeaveGuard }) {
  const [value, setValue] = useState<PromptEnhancementSettings>();
  const [draft, setDraft] = useState<PromptEnhancementSettings>();
  const [readError, setReadError] = useState('');
  const persisted = useRef(props.value);
  const draftRef = useRef<PromptEnhancementSettings | undefined>(undefined);
  const autoSave = useAutoSave(MODEL_AUTO_SAVE_DELAY_MS, props.onBeforeLeave);
  const alive = useRef(true);
  useEffect(() => { if (props.value && !draftRef.current) persisted.current = props.value; }, [props.value]);
  useEffect(() => {
    alive.current = true;
    const read = () => { if (props.value) return; void readPromptEnhancementSettings().then(next => {
      if (alive.current) { setValue(next); setReadError(''); if (!draftRef.current) persisted.current = next; }
    }).catch(cause => { if (alive.current) setReadError(String(cause)); }); };
    read(); window.addEventListener(SETTINGS_CHANGED, read); window.addEventListener('focus', read);
    return () => { alive.current = false; window.removeEventListener(SETTINGS_CHANGED, read); window.removeEventListener('focus', read); };
  }, [props.value]);
  const current = draft ?? props.value ?? value;
  const schedule = (next: PromptEnhancementSettings) => {
    if (!current) return;
    draftRef.current = next; setDraft(next);
    autoSave.schedule(JSON.stringify(next), async () => {
      if (!persisted.current) throw new Error('增强配置尚未读取，请稍后重试');
      const saved = await (props.saveSettings ?? savePromptEnhancementSettings)(next, persisted.current);
      persisted.current = saved;
      if (alive.current) {
        setValue(saved);
        if (draftRef.current === next) { draftRef.current = undefined; setDraft(undefined); }
      }
      window.dispatchEvent(new Event(SETTINGS_CHANGED));
    }, 'enhancement');
  };
  return { value: current, busy: autoSave.status === 'saving', error: autoSave.error || readError,
    status: autoSave.status, retry: autoSave.retry, schedule, flush: autoSave.flush,
    save: (next: PromptEnhancementSettings) => { schedule(next); return autoSave.flush(); } };
}

type EnhancementState = ReturnType<typeof useEnhancementSettings>;
const EnhancementContext = createContext<EnhancementState | undefined>(undefined);

/** 同一个设置边界内的卡片与模型抽屉共用草稿、CAS前像和单写队列。 */
export function PromptEnhancementSettingsBoundary({ children, onBeforeLeave }: { children: ReactNode; onBeforeLeave?: SaveLeaveGuard }) {
  const state = useEnhancementSettings({ onBeforeLeave });
  return <EnhancementContext.Provider value={state}>{children}</EnhancementContext.Provider>;
}

/** 单独选择一个增强模型；不会改默认对话模型，也不会在选择时发起模型请求。 */
export function PromptEnhancementSettingsCard(props: {
  providers: EnhancementProvider[]; value?: PromptEnhancementSettings; saveSettings?: SaveEnhancementSettings; onBeforeLeave?: SaveLeaveGuard;
}) {
  const shared = useContext(EnhancementContext);
  return shared ? <EnhancementSettingsCard {...props} state={shared} /> : <StandaloneEnhancementSettingsCard {...props} />;
}

function StandaloneEnhancementSettingsCard(props: Parameters<typeof PromptEnhancementSettingsCard>[0]) {
  const state = useEnhancementSettings(props);
  return <EnhancementSettingsCard {...props} state={state} />;
}

function EnhancementSettingsCard({ state, ...props }: Parameters<typeof PromptEnhancementSettingsCard>[0] & { state: EnhancementState }) {
  const [draft, setDraft] = useState<{ base: string; text: string }>();
  const [templateNotice, setTemplateNotice] = useState('');
  const savedTemplate = state.value?.template ?? '';
  const template = draft?.text ?? savedTemplate;
  const route = state.value?.model;
  const selected = route ? JSON.stringify([route.providerId, route.model]) : '';
  const providers = props.providers.filter(provider => provider.enabled !== false && provider.hasKey !== false);
  const known = !route || providers.some(provider => provider.id === route.providerId && provider.models.some(model => model.id === route.model));
  return <section className="enhancement-settings-card" aria-label="提示词增强配置" id="prompt-enhancement-settings">
    <h3><Sparkles size={16} />提示词增强</h3>
    <SettingRow title="增强方式与模型" description="双端共用，单独于默认对话模型。选择模型后每次增强会产生模型用量。">
      <BoundedSelect aria-label="提示词增强模型" value={selected} disabled={!state.value || state.busy}
        onChange={event => { const target = event.target.value ? JSON.parse(event.target.value) as [string, string] : undefined;
          state.schedule({ template: state.value!.template, ...(target ? { model: { providerId: target[0], model: target[1] } } : {}) }); }}>
        <option value="">本地整理 · 不消耗 Token</option>
        {!known && <option value={selected} disabled>{route?.model} · 已不可用</option>}
        {providers.map(provider => <optgroup key={provider.id} label={provider.name}>{provider.models.map(model =>
          <option key={model.id} value={JSON.stringify([provider.id, model.id])}>{provider.name} · {model.id}</option>)}</optgroup>)}
      </BoundedSelect>
    </SettingRow>
    <SettingsDisclosure label="自定义增强模板"><p className="muted">用 {'{{prompt}}'} 保留完整输入；配置模型时此模板作为增强规则，不会读取项目文件。</p>
      <textarea aria-label="提示词增强模板" rows={5} maxLength={6000} value={template} onChange={event => setDraft({ base: draft?.base ?? savedTemplate, text: event.target.value })} />
      <div className="compact-actions"><button type="button" disabled={state.busy} onClick={() => setDraft({ base: savedTemplate, text: DEFAULT_ENHANCEMENT_TEMPLATE })}>恢复默认模板</button>
        <button type="button" disabled={!state.value || state.busy || template === state.value.template}
          onClick={() => {
            if (draft && draft.base !== savedTemplate) { setTemplateNotice('模板已在另一端修改，当前草稿保留，请重新打开后对照保存'); return; }
            void state.save({ ...state.value!, template }).then(saved => { if (saved) { setDraft(undefined); setTemplateNotice(''); } });
          }}>保存模板</button></div>{templateNotice && <p role="alert">{templateNotice}</p>}
    </SettingsDisclosure>
    {state.status !== 'idle' && <AutoSaveIndicator status={state.status} error={state.error} />}
    {state.error && <p role="alert">{state.error}<button type="button" onClick={() => void state.retry()}>重试保存增强配置</button></p>}
  </section>;
}

/** 模型抽屉快捷绑定，其他模型的既有能力与主对话选择保持独立。 */
export function PromptEnhancementModelChoice(props: { providerId: string; model: string; onBeforeLeave?: SaveLeaveGuard }) {
  const shared = useContext(EnhancementContext);
  const flush = shared?.flush;
  const { onBeforeLeave } = props;
  useEffect(() => {
    if (!flush) return;
    onBeforeLeave?.(flush);
    return () => onBeforeLeave?.(undefined);
  }, [onBeforeLeave, flush]);
  return shared ? <EnhancementModelChoice {...props} state={shared} /> : <StandaloneEnhancementModelChoice {...props} />;
}

function StandaloneEnhancementModelChoice(props: Parameters<typeof PromptEnhancementModelChoice>[0]) {
  const state = useEnhancementSettings({ onBeforeLeave: props.onBeforeLeave });
  return <EnhancementModelChoice {...props} state={state} />;
}

function EnhancementModelChoice({ providerId, model, state }: Parameters<typeof PromptEnhancementModelChoice>[0] & { state: EnhancementState }) {
  const checked = state.value?.model?.providerId === providerId && state.value.model.model === model;
  return <section aria-label="模型提示词增强"><SettingRow title="用此模型增强提示词" description="全局只指定一个增强模型，预览后由你采用。">
    <Switch aria-label="用此模型增强提示词" disabled={!state.value || state.busy} checked={checked}
      onCheckedChange={enabled => { if (state.value) state.schedule({ template: state.value.template,
        ...(enabled ? { model: { providerId, model } } : {}) }); }} />
  </SettingRow>{state.status !== 'idle' && <AutoSaveIndicator status={state.status} error={state.error} />}
    {state.error && <p role="alert">{state.error}<button type="button" onClick={() => void state.retry()}>重试保存增强配置</button></p>}</section>;
}
