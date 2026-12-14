import { ActionButton } from '../components/ActionTooltip';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Pencil, Trash2, Palette, Terminal, SlidersHorizontal, Boxes,
  Brain, BookOpen, Plug, Bot, BarChart3, Wand2, SearchCode, Folder, CircleHelp, RefreshCw, Plus, Eye, EyeOff, Settings2 } from 'lucide-react';
import { post, request, type ProviderConfiguration, type WorkbenchSettings } from './protocol';
import { uiText } from './translation';
import { Management } from './Management';
import { Worktrees } from './Worktrees';
import { Processes } from './Processes';
import { Hooks } from './Hooks';
import { ContextWindowInput } from '../components/ContextWindowInput';
import { AutoSaveIndicator } from '../components/AutoSaveIndicator';
import { MODEL_AUTO_SAVE_DELAY_MS, useAutoSave } from '../components/useAutoSave';
import { modelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { PanelState } from './PanelState';
import { BoundedSelect } from '../components/BoundedSelect';
import { ProviderBrandIcon } from '../components/ProviderBrandIcon';
import { SettingsDisclosure } from '../components/SettingsDisclosure';
import { Switch } from '../components/ui/Switch';
import { ExecutionPreferencesSettings } from '../components/ExecutionPreferencesSettings';
import type { ModelEgressTransport } from '../api/dataFlow';
import { normalizeExecutionPreferences, type ExecutionPreferences } from '../api/executionPreferences';
import { SettingsPageHeading, SettingsContent } from '../components/ui/SettingsLayout';
import { Button } from '../components/ui/Button';
import { SettingRow } from '../components/SettingRow';
import { AppearanceSettings } from '../components/AppearanceSettings';
import { normalizeAppearanceOptions, type AppearancePatch, type AppearancePreferences } from '../api/appearance';
import { isLocalModelProvider } from '../api/localModelServices';
import { CodeIntelligenceSettings } from '../components/CodeIntelligenceSettings';
import type { CodeWorkspaceReport } from '../api/codeWorkspace';
import { LanguageServers } from './LanguageServers';
import { About } from './About';
import { Projects } from './Projects';
import { Diagnostics } from './Diagnostics';
import { General } from './General';
import { AddModelDialog, ModelFormDialog } from '../components/ModelFormDialog';
import { SegmentedControl } from '../components/SegmentedControl';
import { providerById } from '../data/providers';
import '../components/model-settings.css';
import { SettingsDrawer } from '../components/SettingsDrawer';
import { PromptEnhancementSettingsCard } from '../components/PromptEnhancementSettings';
import type { SubscriptionGateway } from '../api/subscriptionGateways';
import { ExternalAgentSettings } from '../components/ExternalAgentSettings';
import { DataSyncSettings } from '../components/DataSyncSettings';
import type { WorkProfileTransport } from '../api/workProfileCommands';
import { PersonalizationSettings } from '../components/PersonalizationSettings';
import type { PersonalizationTransport } from '../api/personalizationCommands';
import type { ExternalAgentTransport } from '../api/externalAgents';
import { uniqueModelProviders } from '../api/modelSettingsPresentation';
const ideModelEgress: ModelEgressTransport = {
  load: () => request('inspect', { operation: 'workspace', payload: { action: 'modelEgress', command: 'read' } }),
  save: (enabled, expected) => request('inspect', { operation: 'workspace', payload: { action: 'modelEgress', command: 'save', enabled, expected } }),
};

const ideExternalAgent: ExternalAgentTransport = async (input) => {
  const result = await request<Awaited<ReturnType<ExternalAgentTransport>> & { commandError?: string }>('inspect', {
    operation: 'workspace', payload: { action: 'externalAgent', request: input },
  });
  if (result.commandError) throw new Error(result.commandError);
  return result;
};

const ideProfiles: WorkProfileTransport = input => request('inspect', { operation: 'workspace', payload: { action: 'workProfiles', request: input } });
const idePersonalization: PersonalizationTransport = input => request('inspect', { operation: 'workspace', payload: { action: 'personalization', request: input } });
const ideCodeWorkspace=(_workspacePath:string,payload:Record<string,unknown>)=>request<CodeWorkspaceReport>('inspect',{operation:'workspace',payload:{action:'codeWorkspace',...payload}});
const loadExecutionAccess = async () => normalizeExecutionPreferences((await request<ProviderConfiguration>('inspect', { operation: 'configuration' })).executionPreferences);
const saveExecutionAccess = async (next: ExecutionPreferences, expected: ExecutionPreferences) => normalizeExecutionPreferences((await request<ProviderConfiguration>('inspect', {
  operation: 'configuration', payload: { action: 'saveExecutionPreferences', executionPreferences: next, expectedExecutionPreferences: expected },
})).executionPreferences);

const CATEGORIES = [
  ['数据同步', RefreshCw], ['个性化', Palette], ['编码精灵', Bot],
  ['安全与权限', SlidersHorizontal], ['能力设置', Boxes],
  ['常规', Settings2], ['外观', Palette], ['环境', Terminal], ['行为', SlidersHorizontal], ['模型', Boxes],
  ['用量', BarChart3], ['记忆', Brain], ['技能', Wand2], ['MCP', Plug], ['子 Agent', Bot], ['知识库', BookOpen],
  ['代码智能', SearchCode], ['工作副本', Boxes], ['钩子', SlidersHorizontal], ['进程', Terminal], ['项目管理', Folder], ['帮助与诊断', CircleHelp], ['关于', BookOpen],
] as const;
const CATEGORY_GROUPS = [
  { label: '基础设置', names: ['常规', '外观', '环境', '模型', '数据同步'] },
  { label: 'Agent 能力', names: ['个性化', '编码精灵', '能力设置', '安全与权限', '行为', '记忆', '技能', 'MCP', '子 Agent', '知识库', '代码智能', '工作副本', '钩子', '进程'] },
  { label: '数据与统计', names: ['项目管理', '用量'] },
  { label: '帮助', names: ['帮助与诊断', '关于'] },
];
const MANAGEMENT_CATEGORIES = ['记忆', '技能', 'MCP', '子 Agent', '知识库', '用量'];
const DESCRIPTIONS: Record<string, string> = {
  数据同步: '管理本机 Agent 画像，导入与导出配置。',
  个性化: '选择主任务回复语气与独立陪伴模型。', 编码精灵: '精灵开关、名字、称呼与互动频率；工作台精灵在PC端显示。',
  安全与权限: '配置默认文件与命令范围。', 能力设置: '电脑控制与系统权限。',
  常规: '管理与 PC 共用的验证和输出偏好。',
  项目管理: '查看本机项目、会话数量和最近活动。',
  帮助与诊断: '检查本地程序、共享历史与配置，按需查看诊断结果。',
  关于: '查看插件、本地运行时版本及版本历史。',
  代码智能:'查看本地索引与语言分布，管理项目检索策略和语言服务器。',
  外观: '选择主题、强调色与界面字号。', 环境: '连接本地程序，管理网络与工具路径。',
  行为: '设置执行模式与单轮运行上限。', 模型: '连接模型、管理供应商，按需选择适合的能力。',
  用量: '查看今日用量、趋势与请求明细。', 记忆: '管理全局偏好与当前项目记忆。',
  技能: '查看技能说明，管理启用状态。', MCP: '管理连接器与本地服务配置。',
  '子 Agent': '管理可调用的专用 Agent。', 知识库: '保存与查看当前项目的资料。',
  工作副本: '管理独立的代码工作副本。', 钩子: '管理任务事件与自动化行为。', 进程: '查看与停止本项目托管任务。',
};

export function Settings({ initial, configuration, onConfiguration, onClose, onPreviewSettings, workspacePath='', supportsCodeIntelligence=false, pluginVersion, runtime, initialTab = '外观' }: {
  initial: WorkbenchSettings; configuration?: ProviderConfiguration;
  onConfiguration: (value: ProviderConfiguration) => void; onClose: () => void;
  onPreviewSettings?: (patch: Pick<Partial<WorkbenchSettings>, 'theme' | 'fontSize' | 'accent'>) => void;
  workspacePath?: string; supportsCodeIntelligence?: boolean;
  pluginVersion?: string; runtime?: string;
  initialTab?: string;
}) {
  const [enhancementOpen, setEnhancementOpen] = useState(false);
  const [tab, setTab] = useState(initialTab);
  const [draft, setDraft] = useState(initial);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<ProviderConfiguration['providers'][number]>();
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [providerSource, setProviderSource] = useState('third-party');
  const [addingProvider, setAddingProvider] = useState(false);
  const [addingModel, setAddingModel] = useState(false);
  const [editingModel, setEditingModel] = useState<number>();
  const [deleteProvider, setDeleteProvider] = useState('');
  const [navigationQuery, setNavigationQuery] = useState('');
  const autoSave = useAutoSave();
  const navigationRevision = useRef(0);
  useEffect(() => () => { navigationRevision.current++; }, []);
  const navigate = async (next?: string) => {
    const revision = ++navigationRevision.current;
    if (!await autoSave.flush() || revision !== navigationRevision.current) return;
    if (next) { setTab(next); setNotice(''); } else onClose();
  };
  const draftRef = useRef(initial);
  const initialRef = useRef(initial);
  const revisionRef = useRef(configuration?.revision);
  const configurationRef = useRef(configuration);
  useEffect(() => { configurationRef.current = configuration; }, [configuration]);
  useEffect(() => { if (configuration?.revision) { revisionRef.current = configuration.revision; } }, [configuration?.revision]);
  useEffect(() => {
    const next = { ...draftRef.current };
    for (const key of Object.keys(initial) as Array<keyof WorkbenchSettings>) {
      if (draftRef.current[key] === initialRef.current[key]) Object.assign(next, { [key]: initial[key] });
    }
    initialRef.current = initial; draftRef.current = next; setDraft(next);
  }, [initial]);
  const t = (value: string) => uiText(draft.language, value);
  const update = (patch: Partial<WorkbenchSettings>) => {
    const next = { ...draftRef.current, ...patch }; draftRef.current = next; setDraft(next);
    if (patch.theme || patch.fontSize || patch.accent) onPreviewSettings?.({ theme: next.theme, fontSize: next.fontSize, accent: next.accent });
    autoSave.schedule('settings:' + JSON.stringify(next), async () => {
      const result = await request<WorkbenchSettings>('settings', { data: next });
      initialRef.current = result;
    }, 'settings');
  };
  const updateAppearance = (patch: AppearancePatch) => {
    const current = configurationRef.current;
    if (!current?.appearance) return;
    const { appearance, ...rest } = patch;
    const next: AppearancePreferences = { ...current.appearance, ...rest,
      appearance: normalizeAppearanceOptions({ ...current.appearance.appearance, ...appearance }) };
    const fields = patch.appearance;
    const updated = { ...current, appearance: next };
    configurationRef.current = updated; onConfiguration(updated);
    const writes = fields ? Object.entries(fields).map(([key, value]) => ({ scope: key,
      payload: { action: 'saveAppearance', appearancePatch: {}, appearanceFields: { [key]: value } } }))
      : [{ scope: Object.keys(patch).join(','), payload: { action: 'saveAppearance', appearancePatch: patch } }];
    for (const write of writes) autoSave.schedule(JSON.stringify(write), async () => {
      const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: write.payload });
      revisionRef.current = result.revision;
    }, 'appearance:' + write.scope);
  };
  async function run(action: () => Promise<void>) {
    setBusy(true); setNotice('');
    try { await action(); } catch (error) { setNotice(error instanceof Error ? error.message : '保存失败'); }
    finally { setBusy(false); }
  }
  async function reloadConfiguration() {
    await run(async () => {
      if (!await autoSave.flush()) { throw new Error('请先重试保存配置，草稿已保留。'); }
      const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration' });
      revisionRef.current = result.revision; configurationRef.current = result; onConfiguration(result);
      setNotice('供应商与本地配置已刷新');
    });
  }
  async function refreshModels(providerId: string) {
    await run(async () => {
      if (!await autoSave.flush()) { throw new Error('请先重试保存配置，草稿已保留。'); }
      const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: {
        action: 'refreshModels', revision: revisionRef.current, providerId,
      } });
      revisionRef.current = result.revision; configurationRef.current = result; onConfiguration(result);
      if (editor?.id === providerId) { setEditor(result.providers.find(provider => provider.id === providerId)); }
      setNotice('模型目录已刷新，已有模型配置保留');
    });
  }
  async function saveProvider(value: NonNullable<typeof editor>, key: string) {
    if (!revisionRef.current) throw new Error('模型设置尚未读取，请稍后重试。');
    if (value.models.some(model => !model.id.trim())) throw new Error('填写模型 ID 后将自动保存。');
    const capabilities = Object.fromEntries(value.models.filter(model => model.contextTokens !== undefined || model.maxOutputTokens !== undefined || model.vision !== undefined || model.flash !== undefined || model.tools !== undefined)
      .map(model => [model.id, { vision: model.vision, flash: model.flash, contextTokens: model.contextTokens, maxOutputTokens: model.maxOutputTokens, tools: model.tools }]));
    const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: {
      action: 'saveProvider', revision: revisionRef.current, providerId: value.id,
      name: value.name,
      replaceVisibleCapabilities: true,
      replaceOutputBudget: true,
      enabled: value.enabled, baseUrl: value.baseUrl, protocol: value.protocol, nativeOutput: value.nativeOutput,
      models: value.models.map(model => model.id), capabilities, ...(key ? { apiKey: key } : {}),
    } });
    revisionRef.current = result.revision; configurationRef.current = result; onConfiguration(result);
  }
  function editProvider(next: NonNullable<typeof editor>, key = apiKey) {
    setEditor(next);
    autoSave.schedule('provider:' + JSON.stringify([next, key]), () => saveProvider(next, key), 'provider:' + next.id, MODEL_AUTO_SAVE_DELAY_MS);
  }
  async function openProvider(next: NonNullable<typeof editor>) {
    if (!await autoSave.flush()) return false;
    setEditor(structuredClone(next)); setApiKey(''); setShowApiKey(false); setEditingModel(undefined); setAddingModel(false);
    return true;
  }
  function openGateway(subscriptionGateway: SubscriptionGateway) {
    void run(async () => {
      if (!await autoSave.flush()) return;
      const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: {
        action: 'createProvider', revision: revisionRef.current, subscriptionGateway,
      } });
      revisionRef.current = result.revision; configurationRef.current = result; onConfiguration(result);
      const provider = result.providers.find(item => item.subscriptionGateway === subscriptionGateway && item.brandId === item.id);
      if (!provider) throw new Error('未找到订阅网关，请刷新供应商');
      if (await openProvider(provider)) { setModelQuery(''); setProviderSource('third-party'); }
    });
  }
  const providerKind = (id: string) => isLocalModelProvider(id) ? 'local'
    : providerById(id).type === 'official' ? 'official' : 'third-party';
  const providers = uniqueModelProviders(configuration?.availableProviders ?? []).map(available => configuration!.providers.find(item => item.id === available.id)
    ?? { ...available, enabled: true, hasKey: false, baseUrl: available.defaultBaseUrl ?? providerById(available.id).base ?? '',
      protocol: providerById(available.id).protocol === 'anthropic' ? 'anthropic' as const : 'openai' as const, models: [] });
  const visibleProviders = providers.filter(provider => providerKind(provider.id) === providerSource
    && `${provider.name} ${provider.models.map(model => model.id).join(' ')}`.toLocaleLowerCase().includes(modelQuery.trim().toLocaleLowerCase()));
  const activeEditor = editor && providerKind(editor.id) === providerSource ? editor : undefined;
  const changeProviderSource = async (source: string) => {
    if (!await autoSave.flush()) return;
    setProviderSource(source); setEditor(undefined); setApiKey(''); setShowApiKey(false);
  };
  return <section className="ide-settings cg-settings-system" aria-label="CodeGhost 设置" onBlurCapture={() => { if (tab !== '模型') void autoSave.flush(); }}>
    <header><ActionButton aria-label="返回对话" onClick={() => void navigate()}><ArrowLeft size={16} /></ActionButton><strong>{t("设置")}</strong><AutoSaveIndicator status={autoSave.status} error={autoSave.error} />{autoSave.status === 'error' && <Button onClick={() => void autoSave.retry()}>重试保存</Button>}</header>
    <div className="ide-settings-layout"><nav aria-label="设置分类" onKeyDown={event => {
      if (event.target instanceof HTMLInputElement) { return; }
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!direction && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + direction + buttons.length) % buttons.length;
      buttons[next]?.click(); buttons[next]?.focus(); buttons[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }}><input className="ide-settings-nav-search" type="search" aria-label="搜索设置" placeholder="搜索" value={navigationQuery} onChange={event => setNavigationQuery(event.target.value)} />
    {CATEGORY_GROUPS.map(group => {
      const entries = CATEGORIES.filter(([name]) => group.names.includes(name) && `${name} ${DESCRIPTIONS[name]}`.toLocaleLowerCase().includes(navigationQuery.trim().toLocaleLowerCase()));
      return entries.length > 0 && <div className="ide-settings-nav-section" key={group.label}><p className="ide-settings-nav-group">{group.label}</p>{entries.map(([name, Icon]) =>
      <ActionButton key={name} aria-label={t(name)} aria-current={tab === name ? 'page' : undefined}
        tabIndex={tab === name ? 0 : -1} onClick={() => { if (tab !== name) void navigate(name); }}>
        <Icon size={16} /><small>{t(name)}</small>
      </ActionButton>)}</div>;
    })}
    {navigationQuery && !CATEGORIES.some(([name]) => `${name} ${DESCRIPTIONS[name]}`.toLocaleLowerCase().includes(navigationQuery.trim().toLocaleLowerCase())) && <p className="muted">无匹配项</p>}</nav>
      <main>
        <SettingsPageHeading title={t(tab)} description={t(DESCRIPTIONS[tab])} />
        <SettingsContent>
        {(tab === '安全与权限' || tab === '能力设置') && <ExecutionPreferencesSettings section={tab === '安全与权限' ? 'security' : 'capabilities'}
          load={loadExecutionAccess} save={saveExecutionAccess} egress={ideModelEgress} />}
        {(tab === '个性化' || tab === '编码精灵') && <PersonalizationSettings section={tab === '个性化' ? 'persona' : 'companion'} ide
          transport={idePersonalization} onBeforeLeave={guard => autoSave.register('personalization', guard)}
          onMainModel={() => { void reloadConfiguration(); }} />}
        {tab === '数据同步' && <DataSyncSettings transport={ideProfiles} onChanged={() => void reloadConfiguration()}
          readFile={async () => (await request<{ content?: string }>('workProfileFile', { action: 'read' })).content}
          saveFile={async content => !(await request<{ cancelled?: boolean }>('workProfileFile', { action: 'save', content })).cancelled} />}
        {tab === '常规' && <General saveQueue={autoSave} />}
        {tab === '项目管理' && <Projects workspacePath={workspacePath} recentPaths={configuration?.recentWorkspacePaths} />}
        {tab === '帮助与诊断' && <Diagnostics settings={draft} runtime={runtime} pluginVersion={pluginVersion} onConfiguration={onConfiguration} />}
        {tab === '关于' && <About pluginVersion={pluginVersion} runtime={runtime} />}
        {tab === '外观' && <>
          {configuration?.appearance ? <AppearanceSettings value={configuration.appearance} onChange={updateAppearance} followLabel="跟随系统 / IDE" />
            : configuration ? <SettingsDisclosure label={t('日常偏好')} icon="i-palette">
              <h3>{t('界面主题')}</h3><div className="theme-choices cg-segments">{[
                ['ide', '跟随 IDE'], ['light', '浅色'], ['dark', '深色'],
              ].map(([mode, label]) => <button type="button" key={mode} aria-pressed={draft.theme === mode}
                onClick={() => update({ theme: mode as WorkbenchSettings['theme'] })}>{t(label)}</button>)}</div>
              <SettingRow title={t('字体大小')}><BoundedSelect aria-label={t('字体大小')} value={draft.fontSize}
                onChange={event => update({ fontSize: Number(event.target.value) })}>{[12, 13, 14, 16, 18, 20, 22].map(size => <option key={size} value={size}>{size}px</option>)}</BoundedSelect></SettingRow>
              <div className="color-choices">{['#54a8ef', '#3ab7a0', '#a78bfa', '#e8a344', '#dc7ba7'].map(color =>
                <ActionButton key={color} aria-label={`强调色 ${color}`} style={{ background: color }} aria-pressed={draft.accent === color}
                  onClick={() => update({ accent: color })} />)}</div>
              <p className="muted">更新 PC 端程序后可共享更多外观设置。</p>
            </SettingsDisclosure> : <PanelState title="尚未读取外观设置" description="连接本地 CodeGhost 程序后可读取共享设置。" onRetry={() => void reloadConfiguration()} />}
          <SettingsDisclosure label="插件语言" icon="i-globe"><SettingRow title={t("界面语言")}><BoundedSelect aria-label={t("界面语言")} value={draft.language} onChange={event => update({ language: event.target.value as WorkbenchSettings['language'] })}><option value="zh-CN">{t("简体中文")}</option><option value="en">English</option></BoundedSelect></SettingRow></SettingsDisclosure>
        </>}
        {tab === '环境' && <><SettingsDisclosure label={t('浏览器与文件位置')} icon="i-folder"><div className="field-action"><Button variant="primary" disabled={busy} onClick={() => void run(async () => {
          const result = await request<{ path: string; message: string }>('discover'); update({ executable: result.path }); setNotice(result.message);
        })}>{t('自动识别 CodeGhost')}</Button><Button disabled={busy} onClick={() => void run(async () => {
          const result = await request<{ path: string; message: string }>('chooseRuntime'); update({ executable: result.path }); setNotice(result.message);
        })}>{t('选择程序')}</Button></div>{[['executable', 'CodeGhost CLI 路径'], ['nodeExecutable', 'Node.js 工具路径（可选）']].map(([key, label]) =>
          <label key={key}>{t(label)}<div className="field-action"><input value={draft[key as 'executable' | 'nodeExecutable']} onChange={event => update({ [key]: event.target.value })} />
            <Button disabled={busy} onClick={() => void run(async () => {
              const result = await request<{ message: string }>('probe', { kind: key === 'executable' ? 'cli' : 'node', path: draft[key as 'executable' | 'nodeExecutable'] });
              setNotice(result.message);
            })}>{t("检查")}</Button></div></label>)}
          <p className="muted">{t('免安装版也会自动识别，无需修改文件名。')}</p></SettingsDisclosure>
          <SettingsDisclosure label={t('网络连接')} icon="i-globe">
          <label>{t("HTTP 代理")}<input value={draft.proxy} placeholder="http://127.0.0.1:7890" onChange={event => update({ proxy: event.target.value })} /></label>
          <label>{t("直连地址")}<input value={draft.noProxy} placeholder="localhost,127.0.0.1,::1" onChange={event => update({ noProxy: event.target.value })} /></label></SettingsDisclosure></>}
        {tab === '行为' && <SettingsDisclosure label={t('日常偏好')} icon="i-gear"><label>{t("默认执行模式")}<BoundedSelect aria-label="默认执行模式" value={draft.permissionMode} onChange={event => update({ permissionMode: event.target.value })}><option value="confirm-changes">{t("更改审批")}</option><option value="fullauto">{t("放手去做")}</option><option value="safe">{t("安全自动")}</option><option value="plan">{t('先看计划')}</option><option value="ask-all">{t("逐项审批")}</option><option value="read-only">{t("只读")}</option></BoundedSelect></label>
          <label>{t("单轮运行上限（分钟）")}<input type="number" min={1} max={1440} value={draft.maxMinutes} onChange={event => update({ maxMinutes: Number(event.target.value) })} /></label></SettingsDisclosure>}
        {tab === '模型' && <section className="settings-models ide-model-workspace">
          <div className="mm-connection-toolbar"><button type="button" className="btn ghost" onClick={() => setEnhancementOpen(true)}><Settings2 size={14} />提示词增强</button><SegmentedControl label="模型运行位置" value={providerSource}
            onChange={value => void changeProviderSource(value)} options={[{ value: 'official', label: '官方渠道' },
              { value: 'third-party', label: '第三方供应商' }, { value: 'local', label: '本地直连' }, { value: 'cli', label: '原生订阅 / CLI' }]} />
            {providerSource !== 'cli' && <Button disabled={busy || !configuration} onClick={() => setAddingProvider(true)}><Plus size={14} />添加供应商</Button>}
            <ActionButton aria-label="刷新供应商" disabled={busy} onClick={() => void reloadConfiguration()}><RefreshCw size={16} /></ActionButton>
          </div>
          {providerSource === 'cli' ? <ExternalAgentSettings key={workspacePath} workspacePath={workspacePath} transport={ideExternalAgent}
            onGateway={openGateway} gatewayBusy={busy || !configuration}
            configuredGateways={configuration?.providers.map(provider => provider.subscriptionGateway)}
            openDocs={url => post('link', { url })}
            onBeforeLeave={guard => autoSave.register('cli', guard)} /> : <><input type="search" aria-label="搜索供应商或模型" placeholder="搜索供应商或模型" value={modelQuery} onChange={event => setModelQuery(event.target.value)} />
          <div className="mm-workspace"><nav className="mm-provider-list" aria-label="模型供应商列表">
            {visibleProviders.map(provider => <button type="button" key={provider.id} disabled={busy}
              aria-current={activeEditor?.id === provider.id ? 'page' : undefined} onClick={() => void openProvider(provider)}>
              <ProviderBrandIcon providerId={provider.brandId ?? provider.id} name={provider.avatarName ?? provider.name} />
              <span>{provider.name}</span><i className="mm-provider-dot" role="img" aria-label={provider.hasKey ? '已配置，尚未验证连接' : '未配置'} />
            </button>)}
            {!visibleProviders.length && <p className="muted">没有匹配的供应商</p>}
          </nav><div className="mm-provider-content">
            {!activeEditor && <PanelState title={configuration ? '选择供应商' : '尚未读取模型设置'} description="从左侧选择供应商查看连接与模型。" />}
          {activeEditor && editor && <form className="provider-editor" onSubmit={event => { event.preventDefault(); void autoSave.flush(); }}>
            <header className="mm-detail-heading"><h3>{editor.name}</h3>
              {editor.id.startsWith('oneapi-') && <ActionButton aria-label="删除供应商" disabled={busy}
                onClick={() => setDeleteProvider(editor.id)}><Trash2 size={15} /></ActionButton>}</header><section className="mm-setup-section"><h3>连接信息</h3>
            {editor.subscriptionGateway && <p className="muted">订阅网关 · 仅接受获授权的 API 地址和密钥</p>}
            <label>{t("服务地址")}<input value={editor.baseUrl} onChange={event => editProvider({ ...editor, baseUrl: event.target.value })} /></label>
            {isLocalModelProvider(editor.id) && <Button disabled={busy || !editor.baseUrl} onClick={() => void run(async () => {
              if (!await autoSave.flush()) throw new Error('请先重试保存连接配置');
              const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: {
                action: 'discoverLocalModels', revision: revisionRef.current, providerId: editor.id, baseUrl: editor.baseUrl,
              } });
              revisionRef.current = result.revision; onConfiguration(result);
              setEditor(result.providers.find(provider => provider.id === editor.id)); setApiKey('');
            })}>连接并刷新本地模型</Button>}
            <label>API Key<div className="field-action"><input type={showApiKey ? 'text' : 'password'} autoComplete="off" value={apiKey} placeholder={editor.hasKey ? '已保存密钥，留空保留' : '在此输入密钥'} onChange={event => { setApiKey(event.target.value); editProvider(editor, event.target.value); }} /><ActionButton aria-label={showApiKey ? '隐藏输入的密钥' : '显示输入的密钥'} aria-pressed={showApiKey} onClick={() => setShowApiKey(value => !value)}>{showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}</ActionButton></div></label>
            {editor.protocol !== 'anthropic' && <label className="horizontal">回复长度跟随模型<Switch aria-label="回复长度跟随模型" checked={editor.nativeOutput !== false} onCheckedChange={nativeOutput => editProvider({ ...editor, nativeOutput })} /></label>}
            <SettingsDisclosure label="连接选项"><label>供应商名称<input value={editor.name} maxLength={80} onChange={event => editProvider({ ...editor, name: event.target.value })} /></label>
              <label className="horizontal">{t("启用供应商")}<Switch aria-label={t('启用供应商')} checked={editor.enabled} onCheckedChange={enabled => editProvider({ ...editor, enabled })} /></label>
              <label>{t("接口协议")}<BoundedSelect value={editor.protocol} onChange={event => editProvider({ ...editor, protocol: event.target.value as typeof editor.protocol })}><option value="openai">{t("OpenAI 兼容")}</option><option value="anthropic">Anthropic</option><option value="responses">Responses</option></BoundedSelect></label>
            </SettingsDisclosure>
            </section>
            <section className="mm-setup-section"><div className="mm-catalog-status"><h3>模型列表</h3>
              <Button type="button" disabled={busy} onClick={() => setAddingModel(true)}><Plus size={13} />添加模型</Button>
              {!isLocalModelProvider(editor.id) && <Button disabled={busy || !editor.enabled} onClick={() => void refreshModels(editor.id)}><RefreshCw size={14} />刷新列表</Button>}</div>
              <div className="ide-compact-models">{editor.models.map((model, index) => <div className="model-row" key={model.id}>
                <span title={model.id}>{model.id}</span>{model.vision && <small className="capability">视觉</small>}
                {model.contextTokens && <small className="capability blue">{model.contextTokens >= 1000000
                  ? (model.contextTokens / 1000000) + 'M' : Math.round(model.contextTokens / 1000) + 'K'}</small>}
                <ActionButton aria-label={`编辑 ${model.id} 的能力`} onClick={() => setEditingModel(index)}><Pencil size={13} /></ActionButton>
              </div>)}</div>
              {!editor.models.length && <p className="muted">暂无模型，可刷新目录或手动添加。</p>}
            </section>
          </form>}
          {editor && addingModel && <AddModelDialog basicOnly contextRange={{ minimum: 1000, maximum: 2000000 }} existing={editor.models.map(model => model.id)} protocol={editor.protocol}
            onClose={() => setAddingModel(false)} onSave={(id, capabilities) => {
              editProvider({ ...editor, models: [...editor.models, { id, routeRevision: '', vision: capabilities.vision,
                tools: capabilities.tools, contextTokens: capabilities.contextTokens, maxOutputTokens: capabilities.maxOutputTokens }] });
              setAddingModel(false);
            }} />}
          {editor && editingModel !== undefined && <ModelFormDialog title="编辑模型" description={editor.name}
            onClose={() => { void autoSave.flush().then(saved => { if (saved) setEditingModel(undefined); }); }}
            footer={<><AutoSaveIndicator status={autoSave.status} error={autoSave.error} /><Button type="button"
              onClick={() => { void autoSave.flush().then(saved => { if (saved) setEditingModel(undefined); }); }}>保存并关闭</Button></>}>
            {editor.models.filter((_, index) => index === editingModel).map(model => <div className="model-editor" key={editingModel}><label>{t("模型 ID")}<input value={model.id} onChange={event => {
              const capability = modelCapabilityPresentation(event.target.value);
              editProvider({ ...editor, models: editor.models.map((item, i) => i === editingModel ? { ...item, id: event.target.value, contextTokens: capability.contextTokens, vision: capability.vision } : item) });
            }} /></label>
              <label>最大输出 Token<input type="number" min={1} value={model.maxOutputTokens ?? ''}
                onChange={event => editProvider({ ...editor, models: editor.models.map((item, i) => i === editingModel
                  ? { ...item, maxOutputTokens: event.target.value ? Number(event.target.value) : undefined } : item) })} /></label>
              <SettingsDisclosure label="高级配置"><div className="model-capability-fields"><label>{t("模型输入模态")}<BoundedSelect value={model.vision === undefined ? '' : String(model.vision)} onChange={event => editProvider({ ...editor, models: editor.models.map((item, i) => i === editingModel ? { ...item, vision: event.target.value === '' ? undefined : event.target.value === 'true' } : item) })}>
                <option value="">自动识别</option><option value="false">纯文本</option><option value="true">支持视觉</option></BoundedSelect></label>
                <label>{t("上下文 Tokens")}<ContextWindowInput label={`${model.id} 上下文窗口`} value={model.contextTokens} maximum={2000000}
                  effectiveTokens={modelCapabilityPresentation(model.id).contextTokens} onChange={contextTokens => editProvider({ ...editor, models: editor.models.map((item, i) => i === editingModel ? { ...item, contextTokens } : item) })} /></label>
                <label>响应档位<BoundedSelect value={model.flash === undefined ? '' : String(model.flash)} onChange={event => editProvider({ ...editor, models: editor.models.map((item, i) => i === editingModel ? { ...item, flash: event.target.value === '' ? undefined : event.target.value === 'true' } : item) })}><option value="">自动识别</option><option value="true">快速响应</option><option value="false">常规</option></BoundedSelect></label>
                <label>工具调用<BoundedSelect aria-label={`${model.id} 工具调用`} value={model.tools === undefined ? '' : String(model.tools)}
                  onChange={event => editProvider({ ...editor, models: editor.models.map((item, i) => i === editingModel ? { ...item, tools: event.target.value === '' ? undefined : event.target.value === 'true' } : item) })}>
                  <option value="">自动识别</option><option value="true">支持</option><option value="false">不支持</option></BoundedSelect></label></div></SettingsDisclosure>
                <ActionButton type="button" aria-label={`删除模型 ${model.id}`} onClick={() => { editProvider({ ...editor, models: editor.models.filter((_, i) => i !== editingModel) }); setEditingModel(undefined); }}><Trash2 size={14} /></ActionButton></div>)}
          </ModelFormDialog>}
          </div></div></>}
          <SettingsDrawer open={enhancementOpen} title="提示词增强" description="按需配置提示词润色与独立模型。" closeLabel="关闭提示词增强" onClose={() => { void autoSave.flush().then(saved => { if (saved) setEnhancementOpen(false); }); }}>{configuration?.promptEnhancement && <PromptEnhancementSettingsCard providers={configuration.providers}
          onBeforeLeave={guard => autoSave.register('enhancement', guard)}
          value={configuration.promptEnhancement} saveSettings={async (next, expected) => {
            const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: {
              action: 'savePromptEnhancement', promptEnhancement: next, expectedEnhancement: expected,
            } });
            if (!result.promptEnhancement) throw new Error('本地核心未回传增强配置，请更新后重试');
            onConfiguration(result); return result.promptEnhancement;
          }} />}</SettingsDrawer>
          {addingProvider && <ModelFormDialog title="添加供应商" description="选择已有渠道或创建独立的第三方配置。"
            busy={busy} onClose={() => setAddingProvider(false)}><div className="mm-provider-picker">
            <Button disabled={busy} onClick={() => void run(async () => {
              if (!await autoSave.flush()) throw new Error('请先重试保存配置');
              const previous = new Set(configuration?.providers.map(provider => provider.id));
              const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: { action: 'createProvider', revision: revisionRef.current } });
              revisionRef.current = result.revision; configurationRef.current = result; onConfiguration(result);
              setApiKey(''); setShowApiKey(false); setEditor(result.providers.find(provider => !previous.has(provider.id)));
              setProviderSource('third-party'); setAddingProvider(false);
            })}><Plus size={14} />自定义供应商</Button>
            {providers.map(provider => <button type="button" key={provider.id} onClick={() => { void openProvider(provider)
              .then(saved => { if (saved) { setProviderSource(providerKind(provider.id)); setAddingProvider(false); } }); }}>
              <ProviderBrandIcon providerId={provider.brandId ?? provider.id} name={provider.avatarName ?? provider.name} />{provider.name}</button>)}
            </div></ModelFormDialog>}
          {deleteProvider && <ModelFormDialog title="删除供应商配置" description="将移除本机连接、密钥与相关路由。" busy={busy}
            onClose={() => setDeleteProvider('')} footer={<><Button disabled={busy} onClick={() => setDeleteProvider('')}>取消</Button>
              <button type="button" className="btn danger" disabled={busy} onClick={() => void run(async () => {
                if (!await autoSave.flush()) throw new Error('请先重试保存配置');
                const result = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: {
                  action: 'deleteProvider', revision: revisionRef.current, providerId: deleteProvider } });
                revisionRef.current = result.revision; configurationRef.current = result; onConfiguration(result);
                setDeleteProvider(''); setEditor(undefined); setApiKey('');
              })}>确认删除</button></>}><p>删除后无法撤销。</p>{notice && <p role="alert">{notice}</p>}</ModelFormDialog>}
        </section>}
        {tab === '代码智能' && (supportsCodeIntelligence ? <><CodeIntelligenceSettings workspacePath={workspacePath} transport={ideCodeWorkspace}/><LanguageServers workspacePath={workspacePath} onMcp={()=>setTab('MCP')}/></> : <PanelState title="需要更新本地核心" description="当前程序尚不支持代码智能控制台，已有对话与模型设置仍可使用。"/>)}
        {tab === '工作副本' ? <SettingsDisclosure label="工作副本" icon="i-folder"><Worktrees /></SettingsDisclosure> : tab === '钩子' ? <SettingsDisclosure label="事件钩子" icon="i-zap"><Hooks /></SettingsDisclosure> : tab === '进程' ? <SettingsDisclosure label="托管进程" icon="i-terminal"><Processes /></SettingsDisclosure> : MANAGEMENT_CATEGORIES.includes(tab) && <Management key={tab} category={tab} />}
        <p role="status">{notice}</p>
        </SettingsContent>
      </main></div>
  </section>;
}
