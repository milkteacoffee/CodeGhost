import { useCallback, useEffect, useRef, useState, lazy, Suspense } from 'react';
import { PERSONA_STYLES, withPersonalization, type Personalization } from '../api/personalization';
import { PERSONALIZATION_LANGUAGES, PERSONALIZATION_DIALECTS } from '../api/personalizationLanguage';
import { PersonalizationChoice } from './PersonalizationChoice';
import { withOutputStyle } from '../api/outputStyles';
import { personalizationCommand, type PersonalizationSnapshot, type PersonalizationTransport } from '../api/personalizationCommands';
import { isLocalModelProvider } from '../api/localModelServices';
import { generationOnlyModelNotice } from '../api/modelOutput';
import { BoundedSelect } from './BoundedSelect';
import { SegmentedControl } from './SegmentedControl';
import { Switch } from './ui/Switch';
import { SettingRow } from './SettingRow';
import { AutoSaveIndicator } from './AutoSaveIndicator';
import { useAutoSave, type SaveLeaveGuard } from './useAutoSave';
import './companion-personalization.css';
import './personalization-refinement.css';

const CompanionStudio = lazy(() => import('./CompanionAppearanceSettings'));

/** 个性化与精灵设置共享单一草稿、保存队列和前像；切页失败时保留编辑。 */
export function PersonalizationSettings({ section, transport = personalizationCommand, onBeforeLeave, onMainModel, ide = false }: {
  section: 'persona' | 'companion'; transport?: PersonalizationTransport; onBeforeLeave?: SaveLeaveGuard;
  onMainModel?: (target: { providerId: string; model: string }) => void; ide?: boolean;
}) {
  const [snapshot, setSnapshot] = useState<PersonalizationSnapshot>();
  const [draft, setDraft] = useState<Personalization>();
  const [readError, setReadError] = useState('');
  const persisted = useRef<PersonalizationSnapshot | undefined>(undefined);
  const draftRef = useRef<Personalization | undefined>(undefined);
  const active = useRef(true);
  const save = useAutoSave(450, onBeforeLeave);
  const load = useCallback(async () => {
    setReadError('');
    try {
      const next = await transport({ command: 'read' });
      if (active.current) { persisted.current = next; setSnapshot(next); }
    } catch { if (active.current) { setReadError('个性化设置读取失败，当前草稿已保留。'); } }
  }, [transport]);
  useEffect(() => {
    active.current = true;
    queueMicrotask(() => { if (active.current) { void load(); } });
    return () => { active.current = false; };
  }, [load]);
  const value = draft ?? snapshot?.value;
  const update = (patch: Partial<Personalization>) => {
    if (!value) { return; }
    const next = { ...value, ...patch }; draftRef.current = next; setDraft(next);
    save.schedule(JSON.stringify(next), async () => {
      if (!persisted.current) { throw new Error('请先读取个性化设置'); }
      const saved = await transport({ command: 'save', value: next, expected: persisted.current.value, scope: persisted.current.scope });
      persisted.current = saved;
      if (active.current) {
        setSnapshot(saved);
        if (draftRef.current === next) { draftRef.current = undefined; setDraft(undefined); }
      }
    }, 'personalization');
  };
  if (!value) { return <div role={readError ? 'alert' : 'status'}>{readError || '正在读取个性化设置…'}
    {readError && <button type="button" onClick={() => void load()}>重新读取</button>}</div>; }
  const configuration = snapshot?.configuration;
  const providers = configuration?.providers.filter(item => item.enabled && item.hasKey) ?? [];
  const modelOptions = providers.flatMap(provider => provider.models.filter(model => !generationOnlyModelNotice(provider.id, model.id)).map(model => ({ providerId: provider.id,
    model: model.id, label: `${provider.name} · ${model.id}${isLocalModelProvider(provider.id) ? ' · 本地' : ''}` })));
  const selectedCompanion = value.companionModel ? JSON.stringify([value.companionModel.providerId, value.companionModel.model]) : '';
  const selectedMain = configuration?.current?.model ? JSON.stringify([configuration.current.providerId, configuration.current.model]) : '';
  let preview = '';
  try { preview = withOutputStyle(withPersonalization('', value), snapshot?.output?.choices
    .find(style => style.id === snapshot.output?.id) as import('../api/outputStyles').OutputStyle | undefined); }
  catch { preview = '请先完成有效的身份与风格设置，当前草稿尚未保存。'; }
  const modelSelect = (kind: 'main' | 'companion') => {
    const selected = kind === 'main' ? selectedMain : selectedCompanion;
    const label = kind === 'main' ? '主任务模型' : '陪伴模型';
    const available = !selected || modelOptions.some(item => JSON.stringify([item.providerId, item.model]) === selected);
    return <BoundedSelect aria-label={label} value={selected} onChange={event => {
      const target = event.target.value ? JSON.parse(event.target.value) as [string, string] : undefined;
      if (kind === 'companion') { update({ companionModel: target ? { providerId: target[0], model: target[1] } : undefined }); return; }
      if (!target || !configuration) { return; }
      save.schedule(event.target.value, async () => {
        const saved = await transport({ command: 'selectMain', providerId: target[0], model: target[1],
          revision: persisted.current!.configuration.revision, scope: persisted.current!.scope });
        persisted.current = saved;
        if (active.current) { setSnapshot(saved); }
        onMainModel?.({ providerId: target[0], model: target[1] });
      }, 'main-model');
    }}>
      <option value="" disabled={kind === 'main'}>{kind === 'main' ? '请先在模型页配置模型' : '未选择 · 不自动调用主模型'}</option>
      {!available && <option value={selected} disabled>原模型已不可用，请重新选择</option>}
      {modelOptions.map(item => <option key={JSON.stringify([item.providerId, item.model])}
        value={JSON.stringify([item.providerId, item.model])}>{item.label}</option>)}
    </BoundedSelect>;
  };
  return <div className="personalization-settings" aria-label={section === 'persona' ? '个性化风格设置' : '编码精灵设置'}>
    {section === 'companion' ? <>
      <section className="personalization-card">
        <h2>让陪伴恰到好处</h2><p>精灵只在需要时出现，陪伴不占用文件阅读空间。</p>
        <SettingRow title="启用编码精灵" description="关闭后隐藏工作台图标，并关闭已打开的桌面精灵。">
          <Switch aria-label="启用编码精灵" checked={value.enabled} onCheckedChange={enabled => update({ enabled })} />
        </SettingRow>
        <SettingRow title="精灵动画" description="关闭后保留状态文字，精灵静止显示。"><Switch aria-label="精灵动画" checked={value.animation}
          onCheckedChange={animation => update({ animation })} /></SettingRow>
        <div className="persona-identity-grid companion-identity-grid">
          <label>精灵的名字<input className="persona-text-input" aria-label="精灵的名字" value={value.name} maxLength={24} placeholder="例如：小灵、贾维斯"
            onChange={event => update({ name: event.target.value })} onBlur={() => void save.flush()} /></label>
          <label>精灵怎么称呼你<input className="persona-text-input" aria-label="精灵怎么称呼你" value={value.address} maxLength={40} placeholder="例如：老板、极客、我的名字"
            onChange={event => update({ address: event.target.value })} onBlur={() => void save.flush()} /></label>
        </div>
      </section>
      <section className="personalization-card"><h2>任务与陪伴分别选模型</h2>
        <div className="persona-model-grid"><label>主任务模型{modelSelect('main')}<small>影响代码生成质量，运行中的任务沿用本轮模型。</small></label>
          <label>陪伴 / 闲聊模型{modelSelect('companion')}<small>仅用于精灵闲聊，推荐低成本模型；费用取决于服务。</small></label></div>
      </section>
      <section className="personalization-card"><h2>互动频率</h2>
        <SegmentedControl label="互动频率" value={value.frequency} onChange={frequency => update({ frequency: frequency as Personalization['frequency'] })}
          options={[{ value: 'quiet', label: '安静专注' }, { value: 'occasional', label: '偶尔互动' }, { value: 'chatty', label: '话痨陪伴' }]} />
        <p>输入提醒在本机匹配；安静模式不主动打扰。</p>
      </section>
      {!ide && <details className="personalization-card"><summary>外观、装扮与更多互动</summary>
        <Suspense fallback={<p role="status">正在打开精灵档案…</p>}><CompanionStudio /></Suspense>
      </details>}
    </> : <>
      <section className="personalization-card"><h2>身份设定</h2><div className="persona-identity-grid">
        <label>Agent 怎么称呼您<input className="persona-text-input" aria-label="Agent 怎么称呼您" value={value.address} maxLength={40} placeholder="如：老板、极客"
          onChange={event => update({ address: event.target.value })} onBlur={() => void save.flush()} /></label>
        <label>您怎么称呼 Agent<input className="persona-text-input" aria-label="您怎么称呼 Agent" value={value.name} maxLength={24}
          onChange={event => update({ name: event.target.value })} onBlur={() => void save.flush()} /></label>
        <label>您的身份设定<input className="persona-text-input" aria-label="您的身份设定" value={value.userIdentity} maxLength={120} placeholder="如：前端开发"
          onChange={event => update({ userIdentity: event.target.value })} onBlur={() => void save.flush()} /></label>
        <label>Agent 的身份设定<input className="persona-text-input" aria-label="Agent 的身份设定" value={value.agentIdentity} maxLength={120} placeholder="如：耐心的导师"
          onChange={event => update({ agentIdentity: event.target.value })} onBlur={() => void save.flush()} /></label>
      </div></section>
      <section className="personalization-card"><h2>语言艺术</h2>
        {snapshot?.output && <SettingRow title="输出风格" description="与主任务共用原有输出风格设置。"><BoundedSelect aria-label="输出风格" value={snapshot.output.id}
          onChange={event => { const id = event.target.value; save.schedule(id, async () => {
            const result = await transport({ command: 'saveOutputStyle', value: id, expected: persisted.current!.output!.id, scope: persisted.current!.scope });
            persisted.current = result; if (active.current) { setSnapshot(result); }
          }, 'output-style'); }}>{snapshot.output.choices.map(style => <option key={style.id} value={style.id}>{style.name}</option>)}</BoundedSelect></SettingRow>}
        <SettingRow title="语言风格"><PersonalizationChoice label="语言风格" value={value.language} options={PERSONALIZATION_LANGUAGES}
          onChange={language => update({ language: language as Personalization['language'] })} /></SettingRow>
        <SettingRow title="回复语气"><BoundedSelect aria-label="回复语气" value={value.tone} onChange={event => update({ tone: event.target.value as Personalization['tone'] })}>
          <option value="professional">专业严谨</option><option value="encouraging">温柔鼓励</option></BoundedSelect></SettingRow>
      </section>
      <section className="personalization-card"><h2>主 Agent 的交流风格</h2><p>只改变表达方式。权限、工具、预算与验证规则保持有效。</p>
        <div className="persona-style-grid" role="radiogroup" aria-label="回复风格">{PERSONA_STYLES.map((style, index) => <button key={style.id} type="button"
          role="radio" aria-checked={value.style === style.id} className={value.style === style.id ? 'selected' : ''}
          tabIndex={value.style === style.id ? 0 : -1} onKeyDown={event => {
            const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
            if (!direction && event.key !== 'Home' && event.key !== 'End') { return; }
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? PERSONA_STYLES.length - 1
              : (index + direction + PERSONA_STYLES.length) % PERSONA_STYLES.length;
            update({ style: PERSONA_STYLES[next].id });
            event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
          }}
          onClick={() => update({ style: style.id })}><strong>{style.name}</strong><span>{style.description}</span></button>)}</div>
        {(value.style === 'dialect' || value.language === 'dialect') && <label>选择具体方言/语言<PersonalizationChoice label="选择具体方言/语言"
          value={value.dialect} options={PERSONALIZATION_DIALECTS} onChange={dialect => update({ dialect: dialect as Personalization['dialect'] })} /></label>}
        <details><summary>自定义表达规则</summary><label>自定义风格提示词<textarea aria-label="自定义风格提示词" rows={5} maxLength={3000}
          placeholder="例如：每段不超过两句话，先给结论再解释原因。" value={value.customPrompt}
          onChange={event => update({ customPrompt: event.target.value })} /></label>
          <p>作为表达偏好加入主任务与陪伴提示词，不是绕过审批或修改项目规则的系统指令。下一轮生效。</p></details>
      </section>
      <section className="personalization-card"><h2>System Prompt 预览</h2><p>下方预览与下一轮主任务使用同一生成逻辑；其他工具与项目规则按任务追加。</p>
        <textarea aria-label="System Prompt 预览" readOnly rows={9} value={preview} /></section>
    </>}
    {save.status !== 'idle' && <AutoSaveIndicator status={save.status} error={save.error} />}
    {(save.error || readError) && <div role="alert">{save.error || readError}<button type="button" onClick={() => void save.retry()}>重试保存</button>
      <button type="button" onClick={() => void load()}>重新读取供对照</button></div>}
  </div>;
}
