import { Activity, Bell, BellRing, ClipboardCheck, FolderOpen, Globe, ListChecks, MemoryStick, Repeat2, SlidersHorizontal, Wrench } from 'lucide-react';
import { SettingLabel } from './SettingLabel';
import './interaction-polish.css';
// ══════════════════════════════════════════════════
// 设置弹窗 + 上下文设置弹窗 + Toast
// ══════════════════════════════════════════════════
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { SettingRow } from './SettingRow';
import { ExecutionPreferencesSettings } from './ExecutionPreferencesSettings';
import { useAppState, useAppDispatch, useToast } from '../store/store';
import { Switch } from './ui/Switch';
import { AgentSkillsWorkspace } from './AgentSkillsWorkspace';
import type { SkillCatalogFilter } from '../api/skillCatalogPresentation';
import { I } from './Icons';
import { HelpDetails } from './HelpDetails';
import { SettingsDisclosure } from './SettingsDisclosure';
import { settingsNavigationTab } from './SettingsNavigation';
import { SettingsWorkspaceFrame } from './SettingsWorkspaceFrame';
import { ExecutionLogSettings } from './ExecutionLogSettings';
import { ModelTraceSettings } from './ModelTraceSettings';
import { VoiceInputSettings } from './VoiceInputSettings';
import { DiagnosticsSection } from './DiagnosticsSection';
import { RecoverySettings } from './RecoverySettings';
import { SettingTip, TipText, Tooltip } from './Tooltip';
import { BoundedSelect } from './BoundedSelect';
import { AppearanceSettings } from './AppearanceSettings';
import { PersonalizationSettings } from './PersonalizationSettings';
import { DataSyncSettings } from './DataSyncSettings';
import { UsageOverview } from './UsageOverview';
import { ProjectsSettings } from './ProjectsSettings';
import { projectOverview } from '../api/projectOverview';
import { useDialogFocus } from './useDialogFocus';
import { fmtTok } from './Chat';
import { CONTEXT_PRESETS, parseContextLimit } from '../lib/contextPresets';
import { getLoginBrowser, setLoginBrowser, type LoginBrowser } from '../api/browserPreference';
import { WebBrowserSettings } from './WebBrowserSettings';
import { clampSubagentRounds, getAgentSettings, HOOK_EVENT_LABELS, HOOK_KIND_LABELS, newAgentHook, newCustomAgent, newUserCommand, normalizeHookKind, saveAgentSettings, SUBAGENT_MAX_ROUNDS, SUBAGENT_MIN_ROUNDS, type AgentSettings, type HookEvent, type HookKind } from '../api/agentSettings';
import { AGENT_TOOL_DEFINITIONS } from '../api/toolSchemas';
import { getConfiguredModels, getConfiguredProviderIds } from '../api/providerConfig';
import { providerById } from '../data/providers';
import type { PowerLevel } from '../data/types';
import { getReasoningCapability, selectedReasoningLevel } from '../api/modelReasoning';
import { CURRENT_VERSION, VERSION_HISTORY } from '@generated/version-history';
import { clearVerificationMemory, getVerificationMemoryStats } from '../api/verificationMemory';
import { importProjectRuntimeConfig, loadProjectAgentConfig, PROJECT_CONFIG_PATH } from '../api/projectConfig';
import { getTaskAttentionEnabled, setTaskAttentionEnabled } from '../api/taskNotifications';
import { EXPERT_CATEGORY_LABELS, EXPERT_PACKAGES, installExpertPackage, installedExpertIds } from '../api/expertCatalog';
import { rebaseDraftOnLatest } from '../api/memoryListCas';
import { deleteProjectMemory, listProjectMemories, newProjectMemory, projectMemoryWorkspaceKey, readProjectMemories, saveProjectMemory, type ProjectMemory } from '../api/projectMemory';
import { deleteUserMemory, listUserMemories, newUserMemory, readUserMemories, saveUserMemory, type UserMemory } from '../api/userMemory';
import { commitMemoryCandidates, describeCommitResult, extractMemoryCandidates, memoryCandidateKindLabel, memoryCapacityNote, memoryScopeLabel, uiMessagesToSources, type MemoryCandidate, type MemoryScope } from '../api/autoMemory';
import { newOutputStyle } from '../api/outputStyles';
import { exportSupportDiagnostics, runSupportDiagnostics, type SupportDiagnostics } from '../api/support';
import { getShortcutSettings, resetShortcutSettings, setShortcut, shortcutFromKeyboardEvent, SHORTCUT_DEFINITIONS, type ShortcutCommandId } from '../api/shortcutSettings';
import { DEFAULT_AGENT_MEMORY_MIB, formatResourceBytes, getSavedAgentMemoryLimitMiB, getSystemResources, MIN_AGENT_MEMORY_MIB, setAgentMemoryLimit, type ResourceSnapshot } from '../api/systemResources';
import { authorizeWorkspace, probeCommandSandboxStatus, setCommandSandboxEnabled } from '../api/workspace';
import { setSandboxStatusCache } from '../api/sandboxState';
import { rememberWorkspacePath } from '../api/workspacePreferences';
import { SearchSettings } from './SearchSettings';
import { ModalModels } from './ModalModels';
import { FeedbackSettings } from './FeedbackSettings';
import { AboutUpdate } from './AboutUpdate';
import { VersionHistory } from './VersionHistory';
import { LocaleEnhancementSettings } from './LocaleEnhancementSettings';
import { ReasoningLanguageSettings } from './ReasoningLanguageSettings';
import { DevelopmentReadiness } from './DevelopmentReadiness';
import { FileReadCacheSettings } from './FileReadCacheSettings';
import { KnowledgeSettings } from './KnowledgeSettings';
import { ProjectHistorySettings } from './ProjectHistorySettings';
import { ProjectConventionsPanel } from './ProjectConventionsPanel';
import { MemoryWorkspaceSettings } from './MemoryWorkspaceSettings';
import { DailyMemorySettings } from './DailyMemorySettings';
import './daily-memory.css';
import { MemoryTransferSettings } from './MemoryTransferSettings';
import { LanguageSupportSettings } from './LanguageSupportSettings';
import { CodeIntelligenceSettings } from './CodeIntelligenceSettings';
import { LanguageServerManager } from './LanguageServerManager';
import { LocalComponentSettings } from './LocalComponentSettings';
import { removeLanguageServer } from '../api/localComponentConfiguration';
import { getSettingsAdvanced, setSettingsAdvanced, settingsContentTab, type SettingsTab } from '../api/settingsViewPrefs';

export function ModalSettings() {
  const state = useAppState(['settingsInitialTab', 'workspacePath', 'defaultWorkspacePath', 'recentWorkspacePaths',
    'sessions', 'mode', 'sessionId', 'sending', 'themeMode', 'themeColor', 'accentColor', 'textSize', 'appearance', 'providerId', 'model']);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const [taskAttention, setTaskAttention] = useState(() => getTaskAttentionEnabled());
  const [loginBrowser, setLoginBrowserState] = useState<LoginBrowser>(() => getLoginBrowser());
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(() => settingsContentTab(state.settingsInitialTab ?? 'general'));
  const [skillsFilter, setSkillsFilter] = useState<SkillCatalogFilter>(state.settingsInitialTab === 'mcp' ? 'mcp' : 'all');
  const modelLeaveGuard = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const navigationRevision = useRef(0);
  const selectSettingsTab = useCallback(async (tab: SettingsTab) => {
    const revision = ++navigationRevision.current;
    if (settingsContentTab(tab) !== settingsTab && modelLeaveGuard.current && !await modelLeaveGuard.current()) return;
    if (revision !== navigationRevision.current) return;
    if (tab === 'mcp') setSkillsFilter('mcp');
    setSettingsTab(settingsContentTab(tab));
  }, [settingsTab]);
  useEffect(() => {
    if (!state.settingsInitialTab) return;
    const target = state.settingsInitialTab;
    dispatch({ type: 'SET', payload: { settingsInitialTab: undefined } });
    void selectSettingsTab(target);
  }, [state.settingsInitialTab, selectSettingsTab, dispatch]);
  useEffect(() => () => { navigationRevision.current++; }, []);
  const [showAdvancedTabs, setShowAdvancedTabs] = useState(getSettingsAdvanced);
  const settingsScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { settingsScrollRef.current?.scrollTo({ top: 0, left: 0 }); }, [settingsTab]);
  const toggleAdvancedTabs = () => {
    const next = !showAdvancedTabs;
    setSettingsAdvanced(next);
    setShowAdvancedTabs(next);

  };
  const [agentSettings, setAgentSettings] = useState<AgentSettings>(() => getAgentSettings());
  const [verificationMemoryStats, setVerificationMemoryStats] = useState(() => getVerificationMemoryStats());
  const [projectMemories, setProjectMemories] = useState<ProjectMemory[]>(() => listProjectMemories(state.workspacePath));
  const activeWorkspacePath = useRef(state.workspacePath);
  useLayoutEffect(() => { activeWorkspacePath.current = state.workspacePath; }, [state.workspacePath]);
  const [userMemories, setUserMemories] = useState<UserMemory[]>(() => listUserMemories());
  const [projectMemoryDrafts, setProjectMemoryDrafts] = useState<Record<string, ProjectMemory>>({});
  const [userMemoryDrafts, setUserMemoryDrafts] = useState<Record<string, UserMemory>>({});
  const [projectMemoryConflicts, setProjectMemoryConflicts] = useState<Record<string, { latest: ProjectMemory | null; base: ProjectMemory | null; message: string }>>({});
  const [userMemoryConflicts, setUserMemoryConflicts] = useState<Record<string, { latest: UserMemory | null; base: UserMemory | null; message: string }>>({});
  const [projectMemoryLoadError, setProjectMemoryLoadError] = useState('');
  const [userMemoryLoadError, setUserMemoryLoadError] = useState('');
  const [memorySaveErrors, setMemorySaveErrors] = useState<Record<string, string>>({});
  const [savingMemoryIds, setSavingMemoryIds] = useState<Set<string>>(() => new Set());
  const [savingCandidates, setSavingCandidates] = useState(false);
  const projectDraftKey = (id: string, workspacePath = state.workspacePath) => `${projectMemoryWorkspaceKey(workspacePath ?? '')}:${id}`;
  const [showExperts, setShowExperts] = useState(false);
  const [memoryCandidates, setMemoryCandidates] = useState<MemoryCandidate[]>([]);
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([]);
  const [diagnostics, setDiagnostics] = useState<SupportDiagnostics | null>(null);
  const [runningDiagnostics, setRunningDiagnostics] = useState(false);
  const [exportingDiagnostics, setExportingDiagnostics] = useState(false);
  const [sandboxStatus, setSandboxStatus] = useState<Awaited<ReturnType<typeof probeCommandSandboxStatus>> | null>(null);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const [shortcutSettings, setShortcutSettingsState] = useState(() => getShortcutSettings());
  const [shortcutQuery, setShortcutQuery] = useState('');
  const [recordingShortcut, setRecordingShortcut] = useState<ShortcutCommandId | null>(null);
  const [agentMemoryLimitMiB, setAgentMemoryLimitMiB] = useState(() => getSavedAgentMemoryLimitMiB());
  const [resourceSnapshot, setResourceSnapshot] = useState<ResourceSnapshot | null>(null);
  const [savingMemoryLimit, setSavingMemoryLimit] = useState(false);
  const close = async () => {
    const revision = ++navigationRevision.current;
    if (modelLeaveGuard.current && !await modelLeaveGuard.current()) return;
    if (revision !== navigationRevision.current) return;
    if (savingMemoryIds.size || savingCandidates) return toast('记忆正在保存，请稍候再关闭');
    if ((Object.keys(projectMemoryDrafts).length || Object.keys(userMemoryDrafts).length)
      && !window.confirm('仍有未保存的记忆草稿。关闭将丢弃这些草稿，是否继续？')) return;
    dispatch({ type: 'SET', payload: { modalSettings: false } });
  };
  const dismissSettings = () => {
    if (recordingShortcut) setRecordingShortcut(null);
    else close();
  };


  useEffect(() => {
    getSystemResources().then(snapshot => {
      setResourceSnapshot(snapshot);
      if (snapshot.agentMemoryLimitBytes != null) {
        setAgentMemoryLimitMiB(Math.round(snapshot.agentMemoryLimitBytes / (1024 * 1024)));
      }
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;
    setProjectMemories(listProjectMemories(state.workspacePath));
    void readProjectMemories(state.workspacePath).then(memories => {
      if (active) { setProjectMemories(memories); setProjectMemoryLoadError(''); }
    }).catch(error => {
      if (active) setProjectMemoryLoadError(error instanceof Error ? error.message : '读取项目记忆失败');
    });
    return () => { active = false; };
  }, [state.workspacePath]);

  useEffect(() => {
    let active = true;
    setUserMemories(listUserMemories());
    void readUserMemories().then(memories => {
      if (active) { setUserMemories(memories); setUserMemoryLoadError(''); }
    }).catch(error => {
      if (active) setUserMemoryLoadError(error instanceof Error ? error.message : '读取个人记忆失败');
    });
    return () => { active = false; };
  }, []);

  // 沙箱状态只在打开「诊断与支持」时探测一次：这是本机能力查询，不需要常驻轮询。
  useEffect(() => {
    if (settingsTab !== 'diagnostics' || sandboxStatus) return;
    let cancelled = false;
    void probeCommandSandboxStatus().then(status => {
      if (!cancelled) setSandboxStatus(status);
    });
    return () => { cancelled = true; };
  }, [settingsTab, sandboxStatus]);

  // 切换沙箱必须等后端确认：后端可能探测失败而拒绝开启，那时开关要回弹并给出原因，
  // 不能先乐观地显示"已开启"——那正是沙箱最危险的失效方式（用户以为隔离了，其实没有）。
  async function toggleCommandSandbox(enabled: boolean) {
    setSandboxBusy(true);
    setSandboxError(null);
    try {
      const result = await setCommandSandboxEnabled(enabled);
      if (result.applied) {
        const next = sandboxStatus ? { ...sandboxStatus, enabled: result.enabled } : null;
        setSandboxStatus(next);
        // 同步共享缓存：执行面板与审批弹窗读的是同一份进程级状态，
        // 不同步的话它们会继续显示旧的"无沙箱隔离"，和设置面板自相矛盾。
        if (next) setSandboxStatusCache(next);
      } else {
        setSandboxError(result.reason ?? '沙箱未能开启，命令仍以普通权限运行。');
      }
    } catch (error) {
      setSandboxError(error instanceof Error ? error.message : '切换命令沙箱失败');
    } finally {
      setSandboxBusy(false);
    }
  }

  const updateAgentSettings = (patch: Partial<AgentSettings>) => {
    try {
      saveAgentSettings({ ...getAgentSettings(), ...patch });
      setAgentSettings(getAgentSettings());
    } catch (error) { toast(error instanceof Error ? error.message : '设置保存失败，原配置已保留。'); }
  };

  useEffect(() => {
    const refreshSettings = (event: Event) => setAgentSettings((event as CustomEvent<AgentSettings>).detail ?? getAgentSettings());
    window.addEventListener('codeghost:agent-settings', refreshSettings);
    return () => window.removeEventListener('codeghost:agent-settings', refreshSettings);
  }, []);

  const memoryLimitMaxMiB = resourceSnapshot?.systemMemoryTotalBytes
    ? Math.max(MIN_AGENT_MEMORY_MIB, Math.floor(resourceSnapshot.systemMemoryTotalBytes / (1024 * 1024)))
    : Math.max(agentMemoryLimitMiB, DEFAULT_AGENT_MEMORY_MIB * 4);

  const applyMemoryLimit = async () => {
    const next = Math.min(memoryLimitMaxMiB, Math.max(MIN_AGENT_MEMORY_MIB, Math.round(agentMemoryLimitMiB)));
    setAgentMemoryLimitMiB(next);
    setSavingMemoryLimit(true);
    try {
      const snapshot = await setAgentMemoryLimit(next);
      setResourceSnapshot(snapshot);
      toast(`Agent 执行内存上限已设为 ${next} MiB`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存 Agent 内存上限失败');
    } finally {
      setSavingMemoryLimit(false);
    }
  };

  const chooseDefaultWorkspace = async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: '选择默认项目文件夹' });
      if (!selected || Array.isArray(selected)) return;
      const info = await authorizeWorkspace(selected);
      dispatch({
        type: 'SET',
        payload: {
          defaultWorkspacePath: info.path,
          recentWorkspacePaths: rememberWorkspacePath(state.recentWorkspacePaths, info.path),
        },
      });
      toast(`默认项目文件夹已设为：${info.name}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '无法设置默认项目文件夹');
    }
  };

  const clearDefaultWorkspace = () => {
    dispatch({ type: 'SET', payload: { defaultWorkspacePath: '' } });
    toast('已清除自定义目录，普通新对话将恢复系统默认目录');
  };

  // 分类顺序取自专家库自身的声明顺序，不在这里再维护一份重复列表。
  const expertCategories = Array.from(new Set(EXPERT_PACKAGES.map(expert => expert.category)));
  const expertInstalled = installedExpertIds(agentSettings.customAgents);

  /** 一键启用：物化成一份可编辑的 Agent 配置，不预设供应商与模型。 */
  const enableExpert = (expertId: string) => {
    const result = installExpertPackage(agentSettings.customAgents, expertId);
    if (!result.installed) return toast(result.reason ?? '未能启用该专家');
    updateAgentSettings({ customAgents: result.agents });
    toast('已启用，可在对话输入区选择；它的指令可以直接改');
  };

  const addUserMemory = () => {
    const draft = newUserMemory();
    setUserMemoryDrafts(items => ({ ...items, [draft.id]: draft }));
    return draft;
  };

  const editUserMemory = (memory: UserMemory) => {
    setUserMemoryDrafts(items => ({ ...items, [memory.id]: memory }));
    if (!userMemoryConflicts[memory.id]) setMemorySaveErrors(items => ({ ...items, ['user:' + memory.id]: '' }));
  };

  const persistUserMemory = async (id: string, expectedBase?: UserMemory | null, draftOverride?: UserMemory) => {
    const draft = draftOverride ?? userMemoryDrafts[id];
    if (!draft) return;
    const base = expectedBase === undefined ? userMemories.find(memory => memory.id === id) ?? null : expectedBase;
    setSavingMemoryIds(items => new Set(items).add('user:' + id));
    setMemorySaveErrors(items => ({ ...items, ['user:' + id]: '' }));
    const result = await saveUserMemory(draft, base);
    setSavingMemoryIds(items => { const next = new Set(items); next.delete('user:' + id); return next; });
    setUserMemories(result.memories);
    if (result.ok) {
      setUserMemoryDrafts(items => { const next = { ...items }; delete next[id]; return next; });
      setUserMemoryConflicts(items => { const next = { ...items }; delete next[id]; return next; });
      setMemorySaveErrors(items => ({ ...items, ['user:' + id]: result.merged ? '已合并不同字段的并发修改并保存' : '已保存' }));
    } else {
      if (result.reason === 'conflict') setUserMemoryConflicts(items => ({ ...items, [id]: { latest: result.latest ?? null, base, message: result.message } }));
      setMemorySaveErrors(items => ({ ...items, ['user:' + id]: result.message }));
    }
  };

  const resolveUserMemoryConflict = (id: string, keepDraft: boolean) => {
    const conflict = userMemoryConflicts[id];
    if (!conflict) return;
    if (keepDraft) {
      const draft = userMemoryDrafts[id];
      if (!draft) return;
      const rebased = conflict.latest && conflict.base
        ? rebaseDraftOnLatest(draft, conflict.base, conflict.latest, ['title', 'content', 'kind', 'enabled', 'pinned'] as const)
        : draft;
      void persistUserMemory(id, conflict.latest, rebased);
      return;
    }
    setUserMemories(items => conflict.latest
      ? items.some(item => item.id === id) ? items.map(item => item.id === id ? conflict.latest! : item) : [...items, conflict.latest]
      : items.filter(item => item.id !== id));
    setUserMemoryDrafts(items => { const next = { ...items }; delete next[id]; return next; });
    setUserMemoryConflicts(items => { const next = { ...items }; delete next[id]; return next; });
    setMemorySaveErrors(items => ({ ...items, ['user:' + id]: '' }));
  };

  const removeUserMemory = async (id: string) => {
    const expected = userMemories.find(memory => memory.id === id);
    if (!expected) return;
    const result = await deleteUserMemory(expected);
    setUserMemories(result.memories);
    if (result.ok) {
      setUserMemoryDrafts(items => { const next = { ...items }; delete next[id]; return next; });
      setUserMemoryConflicts(items => { const next = { ...items }; delete next[id]; return next; });
    } else toast(result.message);
  };

  /** 切换候选要落到哪一层。层级由用户决定，界面只给默认建议。 */
  const toggleCandidateScope = (id: string) => setMemoryCandidates(items => items.map(item =>
    item.id === id ? { ...item, scope: (item.scope === 'user' ? 'workspace' : 'user') as MemoryScope } : item));

  const addProjectMemory = () => {
    if (!state.workspacePath) return;
    const draft = newProjectMemory();
    setProjectMemoryDrafts(items => ({ ...items, [projectDraftKey(draft.id)]: draft }));
    return draft;
  };

  const editProjectMemory = (memory: ProjectMemory) => {
    const key = projectDraftKey(memory.id);
    setProjectMemoryDrafts(items => ({ ...items, [key]: memory }));
    if (!projectMemoryConflicts[key]) setMemorySaveErrors(items => ({ ...items, ['project:' + memory.id]: '' }));
  };

  const persistProjectMemory = async (id: string, expectedBase?: ProjectMemory | null, draftOverride?: ProjectMemory) => {
    const workspacePath = state.workspacePath;
    if (!workspacePath) return;
    const key = projectDraftKey(id, workspacePath);
    const draft = draftOverride ?? projectMemoryDrafts[key];
    if (!draft) return;
    const base = expectedBase === undefined ? projectMemories.find(memory => memory.id === id) ?? null : expectedBase;
    setSavingMemoryIds(items => new Set(items).add('project:' + id));
    setMemorySaveErrors(items => ({ ...items, ['project:' + id]: '' }));
    const result = await saveProjectMemory(workspacePath, draft, base);
    setSavingMemoryIds(items => { const next = new Set(items); next.delete('project:' + id); return next; });
    if (activeWorkspacePath.current === workspacePath) setProjectMemories(result.memories);
    if (result.ok) {
      setProjectMemoryDrafts(items => { const next = { ...items }; delete next[key]; return next; });
      setProjectMemoryConflicts(items => { const next = { ...items }; delete next[key]; return next; });
      setMemorySaveErrors(items => ({ ...items, ['project:' + id]: result.merged ? '已合并不同字段的并发修改并保存' : '已保存' }));
    } else {
      if (result.reason === 'conflict') setProjectMemoryConflicts(items => ({ ...items, [key]: { latest: result.latest ?? null, base, message: result.message } }));
      setMemorySaveErrors(items => ({ ...items, ['project:' + id]: result.message }));
    }
  };

  const resolveProjectMemoryConflict = (id: string, keepDraft: boolean) => {
    const key = projectDraftKey(id);
    const conflict = projectMemoryConflicts[key];
    if (!conflict) return;
    if (keepDraft) {
      const draft = projectMemoryDrafts[key];
      if (!draft) return;
      const rebased = conflict.latest && conflict.base
        ? rebaseDraftOnLatest(draft, conflict.base, conflict.latest, ['title', 'content', 'enabled', 'pinned'] as const)
        : draft;
      void persistProjectMemory(id, conflict.latest, rebased);
      return;
    }
    setProjectMemories(items => conflict.latest
      ? items.some(item => item.id === id) ? items.map(item => item.id === id ? conflict.latest! : item) : [...items, conflict.latest]
      : items.filter(item => item.id !== id));
    setProjectMemoryDrafts(items => { const next = { ...items }; delete next[key]; return next; });
    setProjectMemoryConflicts(items => { const next = { ...items }; delete next[key]; return next; });
    setMemorySaveErrors(items => ({ ...items, ['project:' + id]: '' }));
  };

  const removeProjectMemory = async (memory: ProjectMemory) => {
    if (!state.workspacePath) return;
    const workspacePath = state.workspacePath;
    const key = projectDraftKey(memory.id, workspacePath);
    const result = await deleteProjectMemory(workspacePath, memory);
    if (activeWorkspacePath.current === workspacePath) setProjectMemories(result.memories);
    if (result.ok) {
      setProjectMemoryDrafts(items => { const next = { ...items }; delete next[key]; return next; });
      setProjectMemoryConflicts(items => { const next = { ...items }; delete next[key]; return next; });
    } else toast(result.message);
  };

  /** 从当前会话抽取自动记忆候选。只读，不写任何东西——是否留下由用户逐条决定。 */
  const extractAutoMemories = () => {
    const session = (state.sessions[state.mode] ?? []).find(item => item.id === state.sessionId);
    const messages = session?.messages ?? [];
    if (!messages.length) return toast('当前会话还没有可用于提取的消息');
    const candidates = extractMemoryCandidates(uiMessagesToSources(messages.map(item => ({
      role: item.t === 'user' ? 'user' : 'tool',
      content: item.text ?? '',
    }))));
    setMemoryCandidates(candidates);
    setSelectedCandidates(candidates.map(item => item.id));
    toast(candidates.length ? `提取到 ${candidates.length} 条候选，确认后再保存` : '这次会话没有发现稳定可复用的记忆候选');
  };

  const saveSelectedAutoMemories = async () => {
    const chosen = memoryCandidates.filter(item => selectedCandidates.includes(item.id));
    if (!chosen.length) return toast('请先勾选要保存的候选');
    setSavingCandidates(true);
    const result = await commitMemoryCandidates(state.workspacePath, chosen);
    setSavingCandidates(false);
    setUserMemories(listUserMemories());
    if (state.workspacePath) setProjectMemories(listProjectMemories(state.workspacePath));
    const retry = new Set(result.retryIds);
    setMemoryCandidates(items => items.filter(item => !selectedCandidates.includes(item.id) || retry.has(item.id)));
    setSelectedCandidates(items => items.filter(id => retry.has(id) || !selectedCandidates.includes(id)));
    toast(describeCommitResult(result));
  };

  const importProjectConfig = async () => {
    if (!state.workspacePath) return toast('请先在会话输入框选择项目文件夹');
    try {
      const project = await loadProjectAgentConfig();
      if (!project) return toast(`当前项目文件夹没有 ${PROJECT_CONFIG_PATH}`);
      const next = importProjectRuntimeConfig(agentSettings, project);
      setAgentSettings(next);
      saveAgentSettings(next);
      toast(`已导入项目配置：${project.skills.length} Skills、${project.commands.length} 命令、${project.agents.length} Agent；MCP 与 Hooks 默认停用`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '导入项目配置失败');
    }
  };

  const runDiagnostics = async () => {
    setRunningDiagnostics(true);
    try {
      const report = await runSupportDiagnostics(state.workspacePath || undefined, CURRENT_VERSION);
      setDiagnostics(report);
      toast(report.checks.some(item => item.status === 'failed') ? '诊断完成，发现需要处理的问题' : '诊断完成');
    } catch (error) {
      toast(error instanceof Error ? error.message : '诊断运行失败');
    } finally {
      setRunningDiagnostics(false);
    }
  };

  const exportDiagnostics = async () => {
    if (!diagnostics) return toast('请先运行一次诊断');
    setExportingDiagnostics(true);
    try {
      const target = await save({
        title: '导出 CodeGhost 诊断报告',
        defaultPath: `CodeGhost-诊断报告-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON 诊断报告', extensions: ['json'] }],
      });
      if (!target) return;
      await exportSupportDiagnostics(target, diagnostics);
      toast('诊断报告已导出，不包含密钥、令牌、代理值、提示词、源码或目录路径');
    } catch (error) {
      toast(error instanceof Error ? error.message : '导出诊断报告失败');
    } finally {
      setExportingDiagnostics(false);
    }
  };

  const captureShortcut = (commandId: ShortcutCommandId, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      setRecordingShortcut(null);
      return;
    }
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
    const shortcut = shortcutFromKeyboardEvent(event);
    if (!shortcut) {
      toast('快捷键必须包含 Ctrl、Alt 或 Meta');
      return;
    }
    try {
      setShortcutSettingsState(setShortcut(commandId, shortcut));
      setRecordingShortcut(null);
      toast(`快捷键已设置为 ${shortcut}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '快捷键设置失败');
    }
  };

  const projectMemoryItems = [...projectMemories];
  const activeProjectDraftPrefix = `${projectMemoryWorkspaceKey(state.workspacePath ?? '')}:`;
  for (const [key, draft] of Object.entries(projectMemoryDrafts)) {
    if (key.startsWith(activeProjectDraftPrefix) && !projectMemoryItems.some(memory => memory.id === draft.id)) projectMemoryItems.push(draft);
  }
  const userMemoryItems = [...userMemories];
  for (const draft of Object.values(userMemoryDrafts)) if (!userMemoryItems.some(memory => memory.id === draft.id)) userMemoryItems.push(draft);


  return (
    <SettingsWorkspaceFrame selected={settingsTab} onSelect={selectSettingsTab} onBack={close} onDismiss={dismissSettings} scrollRef={settingsScrollRef}>
      {settingsTab === 'skills' && <AgentSkillsWorkspace embedded initialFilter={skillsFilter} onFilterChange={setSkillsFilter} workspacePath={state.workspacePath ?? undefined} onSettingsChange={setAgentSettings}
        candidates={(state.sessions[state.mode] ?? []).find(session => session.id === state.sessionId)?.skillCandidates ?? []} onClose={close} />}
          {settingsNavigationTab(settingsTab) === 'developer' && <>
            <div className="developer-segments" role="group" aria-label="开发者设置分类">
              {(['language', 'shortcuts'] as const).map(tab => <button key={tab} type="button"
                aria-pressed={settingsTab === tab} onClick={() => selectSettingsTab(tab)}>
                {tab === 'language' ? '代码智能' : '快捷键'}
              </button>)}
            </div>
          </>}
          {(settingsTab === 'models' || settingsTab === 'generation') && <ModalModels advanced={showAdvancedTabs} onBeforeLeave={guard => { modelLeaveGuard.current = guard; }} />}
          {settingsTab === 'usage' && <UsageOverview sessions={state.sessions.work} onOpenSession={id => {
            if (!state.sessions.work.some(session => session.id === id && !session.archivedAt)) return;
            dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id, patch: { attention: false } } });
            dispatch({ type: 'SET', payload: { sessionId: id, activeFile: 0, chips: null, modalSettings: false } });
          }} />}
          {settingsTab === 'projects' && <ProjectsSettings workspacePath={state.workspacePath} rows={projectOverview(state.sessions.work, state.recentWorkspacePaths)} onOpenSession={id => {
            if (!state.sessions.work.some(session => session.id === id && !session.archivedAt)) { return; }
            dispatch({ type: 'SET', payload: { mode: 'work', sessionId: id, activeFile: 0, chips: null, modalSettings: false } });
          }} />}
          {settingsTab === 'feedback' && <FeedbackSettings appVersion={CURRENT_VERSION} />}
          {settingsTab === 'sync' && <DataSyncSettings onChanged={target => {
            setAgentSettings(getAgentSettings());
            dispatch({ type: 'SET', payload: { ...target, modelSelectionExplicit: Boolean(target.model) } });
          }} />}
          {(settingsTab === 'persona' || settingsTab === 'companion') && <PersonalizationSettings section={settingsTab}
            onBeforeLeave={guard => { modelLeaveGuard.current = guard; }}
            onMainModel={target => dispatch({ type: 'SET', payload: { ...target, modelSelectionExplicit: true } })} />}
          {settingsTab === 'appearance' && <AppearanceSettings value={state}
            onChange={patch => dispatch({ type: 'SET_APPEARANCE', payload: patch })} />}
          {(settingsTab === 'security' || settingsTab === 'capabilities') && <ExecutionPreferencesSettings section={settingsTab} />}
          {settingsTab === 'general' && <>
          <section className="general-preferences" aria-label="常用设置">
            <h2>偏好设置</h2>
            <div className="general-rows">
              <div className="set-row">
                <ListChecks size={16} aria-hidden="true" />
                <div className="grow"><SettingTip label="修改后自动验证" description="结束前发现项目测试、Lint、类型检查或构建命令，并要求 Agent 给出真实结果"><div className="lbl">修改后自动验证</div></SettingTip></div>
                <Tooltip label="修改后自动验证" description="验证命令仍遵守当前执行模式的终端审批规则。" placement="left">
                  <Switch checked={agentSettings.autoVerifyAfterEdits} aria-label="修改后自动验证" onCheckedChange={() => updateAgentSettings({ autoVerifyAfterEdits: !agentSettings.autoVerifyAfterEdits })} />
                </Tooltip>
              </div>
              <div className="set-row">
                <SlidersHorizontal size={16} aria-hidden="true" />
                <div className="grow"><SettingTip label="显示专业配置" description="显示模型路由、工具和其他高级选项，保留已保存的配置和权限。"><div className="lbl">显示专业配置</div></SettingTip></div>
                <Switch checked={showAdvancedTabs} aria-label="显示专业配置" onCheckedChange={toggleAdvancedTabs} />
              </div>
            </div>
          </section>
          <section className="general-preferences" aria-label="输入与环境">
          <h2>输入与环境</h2>
          <div className="general-rows">
          <SettingsDisclosure label="语音输入" icon="i-mic">
            <VoiceInputSettings onConfigure={() => setSettingsTab('models')} />
          </SettingsDisclosure>
          <SettingsDisclosure label="提醒与本机偏好" icon={<Bell size={16} aria-hidden="true" />}>
            <ReasoningLanguageSettings />
            <div className="set-row">
              <div className="grow">
                <SettingTip label="后台任务桌面提醒" description="切换到其他会话后，任务完成、失败或中断时闪烁 Windows 任务栏图标">
                  <SettingLabel icon={BellRing}>后台任务桌面提醒</SettingLabel>
                </SettingTip>
              </div>
              <Tooltip label="后台任务桌面提醒" description="适配免安装包：不抢焦点、不启动后台服务，也不会向系统传递任务标题、提示词、代码或模型回复。应用内待查看徽标始终保留。" placement="left">
                <Switch checked={taskAttention} aria-label="后台任务桌面提醒" onCheckedChange={async () => {
                  try {
                    const enabled = await setTaskAttentionEnabled(!taskAttention);
                    setTaskAttention(enabled);
                    toast(enabled ? '已开启后台任务桌面提醒' : '已关闭后台任务桌面提醒');
                  } catch (error) {
                    setTaskAttention(false);
                    toast(error instanceof Error ? error.message : '无法修改桌面提醒设置');
                  }
                }} />
              </Tooltip>
            </div>
          </SettingsDisclosure>
          <SettingsDisclosure label="浏览器与文件位置" icon="i-folder">

            <div className="settings-disclosure-body">
            <div className="set-row">
              <div className="grow">
                <SettingTip label="账户登录浏览器" description="点击右上角账户图标时使用的外部浏览器">
                  <SettingLabel icon={Globe}>账户登录浏览器</SettingLabel>
                </SettingTip>
              </div>
              <Tooltip label="账户登录浏览器" description="默认跟随 Windows 设置；也可以固定使用 Microsoft Edge 或 Google Chrome。" placement="left">
                <BoundedSelect value={loginBrowser} onChange={(event) => {
                  const value = event.target.value as LoginBrowser;
                  setLoginBrowserState(value);
                  setLoginBrowser(value);
                  toast('登录浏览器设置已保存');
                }}>
                  <option value="default">系统默认浏览器</option>
                  <option value="edge">Microsoft Edge</option>
                  <option value="chrome">Google Chrome</option>
                </BoundedSelect>
              </Tooltip>
            </div>
            <WebBrowserSettings />
            <div className="set-row workspace-default-row">
              <div className="grow">
                <SettingTip label="默认项目文件夹" description="普通新对话的文件与素材默认保存位置，未设置时自动使用系统文档目录下的 CodeGhost/Chats。会话记录仍保存在本机应用数据中；项目对话必须选择已有项目，已有会话保留原绑定。">
                  <SettingLabel icon={FolderOpen}>默认项目文件夹</SettingLabel>
                </SettingTip>
                <div className={`workspace-default-path ${state.defaultWorkspacePath ? '' : 'empty'}`} title={state.defaultWorkspacePath || '尚未设置'}>
                  {state.defaultWorkspacePath || '尚未设置'}
                </div>
              </div>
              <div className="workspace-default-actions">
                <Tooltip label="选择默认项目文件夹" description="选择并验证一个本地目录。验证只会增加授权，不会切换当前会话项目文件夹。" placement="left">
                  <button className="btn" type="button" onClick={() => void chooseDefaultWorkspace()}><I name="i-folder" size={14} />选择文件夹</button>
                </Tooltip>
                {state.defaultWorkspacePath && <Tooltip label="清除默认项目文件夹" description="清除后普通新对话恢复系统默认目录；已有会话和最近记录保留。" placement="left">
                  <button className="icon-btn" type="button" aria-label="清除默认项目文件夹" onClick={clearDefaultWorkspace}><I name="i-x" size={13} /></button>
                </Tooltip>}
              </div>
            </div>
            </div>
          </SettingsDisclosure>
          </div></section>
          {showAdvancedTabs && <SettingsDisclosure label="执行资源" icon="i-mem">

            <div className="settings-disclosure-body">
            <div className="set-row memory-budget-row">
              <div className="grow">
                <SettingTip label="Agent 执行内存上限" description={<>统一限制终端、Agent 与本地 MCP 子进程 · CodeGhost 当前 {formatResourceBytes(resourceSnapshot?.processMemoryBytes ?? null)} · 系统总内存 {formatResourceBytes(resourceSnapshot?.systemMemoryTotalBytes ?? null)}</>}>
                  <SettingLabel icon={MemoryStick}>Agent 执行内存上限</SettingLabel>
                </SettingTip>
              </div>
              <div className="memory-budget-control">
                <input
                  type="range"
                  min={MIN_AGENT_MEMORY_MIB}
                  max={memoryLimitMaxMiB}
                  step={256}
                  value={Math.min(agentMemoryLimitMiB, memoryLimitMaxMiB)}
                  disabled={resourceSnapshot?.memoryLimitSupported === false || savingMemoryLimit}
                  onChange={event => setAgentMemoryLimitMiB(Number(event.target.value))}
                  aria-label="Agent 执行内存上限"
                />
                <label>
                  <input
                    type="number"
                    min={MIN_AGENT_MEMORY_MIB}
                    max={memoryLimitMaxMiB}
                    step={256}
                    value={agentMemoryLimitMiB}
                    disabled={resourceSnapshot?.memoryLimitSupported === false || savingMemoryLimit}
                    onChange={event => setAgentMemoryLimitMiB(Number(event.target.value) || MIN_AGENT_MEMORY_MIB)}
                    onKeyDown={event => { if (event.key === 'Enter') void applyMemoryLimit(); }}
                    aria-label="Agent 内存上限 MiB"
                  />
                  <span>MiB</span>
                </label>
                <Tooltip label="应用内存上限" description="立即更新共享 Job Object，并统一约束运行中及之后启动的终端、Agent 与本地 MCP 子进程。" placement="left">
                  <button type="button" className="btn" disabled={resourceSnapshot?.memoryLimitSupported === false || savingMemoryLimit} onClick={() => void applyMemoryLimit()}>{savingMemoryLimit ? '应用中…' : '应用'}</button>
                </Tooltip>
              </div>
            </div>
            </div>
          </SettingsDisclosure>}
          {showAdvancedTabs && <LocaleEnhancementSettings />}
          </>}
          {settingsTab === 'agent' && (
            <div className="set-sec agent-settings-pane">
              {showAdvancedTabs && (<div className="settings-section-head"><div><SettingTip label="Agent 能力" description={<>支持用户配置与仓库共享的 {PROJECT_CONFIG_PATH}</>} placement="right"><h3>Agent 能力</h3></SettingTip></div><Tooltip label="导入项目配置" description="导入项目声明的 Skills、命令和 Agent；涉及进程或网络的 MCP 与 Hooks 会强制保持停用，需你逐项检查后开启。" placement="left"><button className="btn" type="button" onClick={() => void importProjectConfig()}>导入项目配置</button></Tooltip></div>)}
              <MemoryWorkspaceSettings workspacePath={state.workspacePath || ''}
                personal={{ items: userMemoryItems, drafts: userMemoryDrafts, error: userMemoryLoadError,
                  conflict: id => userMemoryConflicts[id], saving: id => savingMemoryIds.has('user:' + id), status: id => memorySaveErrors['user:' + id],
                  create: addUserMemory, edit: editUserMemory, save: persistUserMemory,
                  remove: memory => removeUserMemory(memory.id), resolve: resolveUserMemoryConflict }}
                project={{ items: projectMemoryItems,
                  drafts: Object.fromEntries(Object.entries(projectMemoryDrafts).filter(([key]) => key.startsWith(activeProjectDraftPrefix)).map(([, memory]) => [memory.id, memory])),
                  error: projectMemoryLoadError, conflict: id => projectMemoryConflicts[projectDraftKey(id)],
                  saving: id => savingMemoryIds.has('project:' + id), status: id => memorySaveErrors['project:' + id],
                  create: addProjectMemory, edit: editProjectMemory, save: persistProjectMemory, remove: removeProjectMemory, resolve: resolveProjectMemoryConflict }}
                projectConventions={<ProjectConventionsPanel key={`conventions:${state.workspacePath}`} workspacePath={state.workspacePath || ''}
                  settings={agentSettings} onChange={updateAgentSettings} />}
                projectFacts={<SettingsDisclosure className="agent-settings-group" label="项目事实与历史" icon="i-doc">
                  <ProjectHistorySettings key={`history:${state.workspacePath}:${state.sessionId}`} workspacePath={state.workspacePath || ''}
                    session={(state.sessions[state.mode] ?? []).find(item => item.id === state.sessionId)} />
                </SettingsDisclosure>} />
              <SettingsDisclosure className="agent-settings-group" label="记忆辅助与迁移" icon="i-doc">

              <div className="set-row">
                <div className="grow"><SettingTip label="本地验证记忆" description={<>{verificationMemoryStats.entries ? `${verificationMemoryStats.workspaces} 个项目文件夹 · ${verificationMemoryStats.resolved} 条已解决线索` : '暂无记录'}；不保存源码、完整日志或项目文件夹明文路径</>}><SettingLabel icon={ClipboardCheck}>本地验证记忆</SettingLabel></SettingTip></div>
                <Tooltip label="清除验证记忆" description="删除本机保存的失败测试名、诊断位置和修复涉及文件，不影响会话与项目文件。" placement="left"><button className="btn" type="button" disabled={!verificationMemoryStats.entries} onClick={() => { clearVerificationMemory(); setVerificationMemoryStats(getVerificationMemoryStats()); toast('已清除本地验证记忆'); }}>清除</button></Tooltip>
              </div>
              <DailyMemorySettings key={`daily-memory:${state.workspacePath}`} workspacePath={state.workspacePath || ''} onSaved={() => {
                setUserMemories(listUserMemories()); setProjectMemories(listProjectMemories(state.workspacePath));
              }} />
              <div className="settings-section-head custom-skills-head">
                <div><SettingTip label="自动记忆候选" description={<>从当前会话里找出值得跨会话保留的内容；只提候选，不自动写入。每条候选标注建议保存到哪一层，点标签可改。{memoryCapacityNote(state.workspacePath)}</>} placement="right"><div className="lbl">自动记忆候选 <span className="cap-count">{memoryCandidates.length}</span></div></SettingTip></div>
                <div className="mcp-audit-actions">
                  <Tooltip label="提取候选" description="扫描当前会话的用户要求、命令失败记录和项目检查命令，列出可能的记忆项。此操作不写入任何内容。" placement="left"><button className="btn" type="button" disabled={savingCandidates} onClick={extractAutoMemories}>提取候选</button></Tooltip>
                  <Tooltip label="保存选中" description="按每条候选标注的层级分别写入：跨项目记忆在所有项目文件夹生效，当前项目记忆只在当前仓库生效。同名记忆会被跳过，不重复添加。" placement="left"><button className="btn" type="button" disabled={!selectedCandidates.length || savingCandidates} onClick={() => void saveSelectedAutoMemories()}>{savingCandidates ? '保存中…' : '保存选中'}</button></Tooltip>
                </div>
              </div>
              {!memoryCandidates.length && <div className="settings-empty">从当前会话提取候选，勾选后保存。</div>}
              <div className="auto-memory-list">
                {memoryCandidates.map(candidate => (
                  <label className="auto-memory-item" key={candidate.id}>
                    <input type="checkbox" aria-label={`选择记忆候选 ${candidate.title}`} checked={selectedCandidates.includes(candidate.id)} disabled={savingCandidates} onChange={event => setSelectedCandidates(value => event.target.checked ? [...value, candidate.id] : value.filter(id => id !== candidate.id))} />
                    <div>
                      <div className="auto-memory-title"><span className="auto-memory-kind">{memoryCandidateKindLabel(candidate.kind)}</span>{candidate.title}</div>
                      <small>{candidate.content}</small>
                      <small className="auto-memory-reason">提取依据：{candidate.reason}</small>
                    </div>
                    <Tooltip label={`保存到${memoryScopeLabel(candidate.scope)}`} description="点击切换这条候选要保存到哪一层：跨项目记忆在所有项目文件夹生效，当前项目记忆只在当前仓库生效。" placement="left">
                      <button type="button" className={`auto-memory-scope ${candidate.scope}`} aria-label={`切换保存位置，当前保存到${memoryScopeLabel(candidate.scope)}`} disabled={savingCandidates} onClick={event => { event.preventDefault(); toggleCandidateScope(candidate.id); }}>{memoryScopeLabel(candidate.scope)}</button>
                    </Tooltip>
                  </label>
                ))}
              </div>
              <MemoryTransferSettings key={'transfer-' + state.workspacePath} onChanged={() => {
                void readProjectMemories(state.workspacePath).then(setProjectMemories).catch(error => setProjectMemoryLoadError(String(error)));
                void readUserMemories().then(setUserMemories).catch(error => setUserMemoryLoadError(String(error)));
              }} />
              <KnowledgeSettings key={`knowledge:${state.workspacePath}`} workspacePath={state.workspacePath || ''} messages={uiMessagesToSources(((state.sessions[state.mode] ?? []).find(item => item.id === state.sessionId)?.messages ?? []).map(item => ({ role: item.t === 'user' ? 'user' : 'tool', content: item.text ?? '' })))} />
              </SettingsDisclosure>
              {showAdvancedTabs && (
              <SettingsDisclosure className="agent-settings-group" label="执行与缓存" icon="i-gear">

              <div className="set-row">
                <div className="grow"><SettingTip label="任务执行轮次" description="下次任务生效；轮次越多，可处理的步骤越多，也可能增加费用。验证与纠偏最多追加 12 轮，收尾总结另计。"><SettingLabel icon={Repeat2}>任务执行轮次</SettingLabel></SettingTip></div>
                <Tooltip label="任务执行轮次" description="选择任务的基础模型调用预算；额度耗尽后保留记录，提示继续处理。" placement="left">
                  <BoundedSelect aria-label="任务执行轮次" value={agentSettings.executionRoundBudget} onChange={event => updateAgentSettings({ executionRoundBudget: Number(event.target.value) })}>
                    {[...new Set([10, 20, 40, 80, 120, 200, agentSettings.executionRoundBudget])].sort((a, b) => a - b).map(value => <option key={value} value={value}>{value} 轮{value === 40 ? '（默认）' : ''}</option>)}
                  </BoundedSelect>
                </Tooltip>
              </div>
              {showAdvancedTabs && <div className="set-row" aria-label="本地工具高级功能"><SettingLabel icon={Wrench}>本地工具</SettingLabel><div className="about-update-actions">{[['我的本地小工具', 'local-tool-library'], ['制作本地小工具', 'local-tool-maker']].map(([label, event]) => <button key={event} type="button" className="btn" onClick={() => { dispatch({ type: 'SET', payload: { modalSettings: false } }); window.dispatchEvent(new Event('codeghost:' + event)); }}>{label}</button>)}</div></div>}
              <FileReadCacheSettings enabled={agentSettings.fileReadCacheEnabled}
                onChange={fileReadCacheEnabled => updateAgentSettings({ fileReadCacheEnabled })}
                directoryEnabled={agentSettings.directoryReadCacheEnabled}
                onDirectoryChange={directoryReadCacheEnabled => updateAgentSettings({ directoryReadCacheEnabled })}
                executionEnabled={agentSettings.queryExecutionCacheEnabled}
                onExecutionChange={queryExecutionCacheEnabled => updateAgentSettings({ queryExecutionCacheEnabled })}
                freshEnabled={agentSettings.readOnlyOutputReuseEnabled}
                onFreshChange={readOnlyOutputReuseEnabled => updateAgentSettings({ readOnlyOutputReuseEnabled })} />
              </SettingsDisclosure>)}
              {showAdvancedTabs && (
              <SettingsDisclosure className="agent-settings-group" label="自定义输出风格" icon="i-edit">

              <div className="settings-section-head custom-skills-head">
                <div><SettingTip label="自定义风格" description="写清楚你希望 Agent 怎么说；不要在这里写安全规则或工具约束，它们不会被执行层采纳。" placement="right"><div className="lbl">自定义风格 <span className="cap-count">{agentSettings.customOutputStyles.length}</span></div></SettingTip></div>
                <Tooltip label="新建输出风格" description="新增一套可复用的表达约束，保存后在上面的下拉框中选择使用。" placement="left"><button className="btn" type="button" onClick={() => updateAgentSettings({ customOutputStyles: [...agentSettings.customOutputStyles, newOutputStyle()] })}>+ 新建风格</button></Tooltip>
              </div>
              <div className="custom-skill-list">
                {agentSettings.customOutputStyles.map(style => (
                  <div className="custom-skill-card" key={style.id}>
                    <div className="custom-skill-head">
                      <input aria-label="输出风格名称" value={style.name} placeholder="例如：提交说明风格" onChange={event => updateAgentSettings({ customOutputStyles: agentSettings.customOutputStyles.map(item => item.id === style.id ? { ...item, name: event.target.value } : item) })} />
                      <Tooltip label="删除输出风格" description="删除这套自定义风格；已选用它的任务会在下次运行时回退到默认风格。" status="warning" placement="top"><button className="icon-btn" aria-label="删除输出风格" onClick={() => updateAgentSettings({ customOutputStyles: agentSettings.customOutputStyles.filter(item => item.id !== style.id), outputStyleId: agentSettings.outputStyleId === style.id ? 'default' : agentSettings.outputStyleId })}><I name="i-x" size={12} /></button></Tooltip>
                    </div>
                    <textarea aria-label="输出风格内容" rows={4} value={style.prompt} placeholder={'例如：\n- 先给结论，再给一条最小复现路径\n- 不解释基础概念\n- 改动用清单列出，不写段落'} onChange={event => updateAgentSettings({ customOutputStyles: agentSettings.customOutputStyles.map(item => item.id === style.id ? { ...item, prompt: event.target.value } : item) })} />
                    <div className="sub">{style.prompt.length} 字符 · 与内置风格一样只作用于表达</div>
                  </div>
                ))}
              </div>
              </SettingsDisclosure>)}
              {showAdvancedTabs && (
              <SettingsDisclosure className="agent-settings-group" label="自定义 Agent" icon="i-neuron">

              <div className="settings-section-head custom-skills-head">
                <div><SettingTip label="专家库" description="内置专家是一套写好工作流程与约束的角色模板，一键启用后会变成你自己的 Agent 配置，可以随意修改。全部内置在本机，不联网下载。" placement="right"><div className="lbl">专家库 <span className="cap-count">{expertInstalled.length}/{EXPERT_PACKAGES.length}</span></div></SettingTip></div>
                <Tooltip label={showExperts ? '收起专家库' : '浏览专家库'} description="按分类查看内置专家，每个都写明了适用场景与是否只读。" placement="left"><button className="btn" type="button" onClick={() => setShowExperts(value => !value)} aria-expanded={showExperts}>{showExperts ? '收起' : '浏览'}</button></Tooltip>
              </div>
              {showExperts && <div className="preset-catalog">
                {expertCategories.map(category => <div className="preset-category" key={category}>
                  <div className="preset-category-label">{EXPERT_CATEGORY_LABELS[category]}</div>
                  {EXPERT_PACKAGES.filter(expert => expert.category === category).map(expert => {
                    const installed = expertInstalled.includes(expert.id);
                    return <div className="preset-card" key={expert.id}>
                      <div className="preset-card-main">
                        <div className="preset-card-title">
                          {expert.name}
                          <span className={`preset-tag ${expert.writes ? 'writes' : 'readonly'}`}>{expert.writes ? '可改动项目文件夹' : '只读'}</span>
                        </div>
                        <small>{expert.summary}</small>
                        <small className="preset-when">适用：{expert.whenToUse}</small>
                      </div>
                      <Tooltip label={installed ? '已启用' : `启用${expert.name}`} description={installed ? '这套专家已经在自定义 Agent 列表里，可以直接改它。' : '生成一份可编辑的 Agent 配置，不会预设供应商与模型。'} placement="left">
                        <button className="btn" type="button" disabled={installed} onClick={() => enableExpert(expert.id)}>{installed ? '已启用' : '启用'}</button>
                      </Tooltip>
                    </div>;
                  })}
                </div>)}
                <div className="hint">只读专家不能修改文件或执行命令。</div>
              </div>}
              <div className="settings-section-head custom-skills-head">
                <div><SettingTip label="自定义 Agent" description="为特定任务绑定系统指令、模型、思考强度、工具、Skills 与 MCP。" placement="right"><div className="lbl">自定义 Agent <span className="cap-count">{agentSettings.customAgents.length}</span></div></SettingTip></div>
                <Tooltip label="新建自定义 Agent" description="创建一套可以在对话输入区选择的独立 Agent 配置。" placement="left"><button className="btn" type="button" onClick={() => updateAgentSettings({ customAgents: [...agentSettings.customAgents, newCustomAgent()] })}>+ 新建 Agent</button></Tooltip>
              </div>
              <div className="custom-skill-list">
                {agentSettings.customAgents.map(agent => {
                  const provider = agent.providerId ? providerById(agent.providerId) : null;
                  const models = provider ? getConfiguredModels(provider) : [];
                  const thinkingCapability = getReasoningCapability({ providerId: agent.providerId || state.providerId, model: agent.model || state.model });
                  return <div className="custom-skill-card" key={agent.id}>
                    <div className="custom-skill-head">
                      <input aria-label="Agent 名称" value={agent.name} placeholder="Agent 名称" onChange={event => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, name: event.target.value } : item) })} />
                      <Tooltip label={agent.enabled ? '停用 Agent' : '启用 Agent'} description="停用后不会出现在对话输入区。" placement="top"><Switch checked={agent.enabled} aria-label="启用自定义 Agent" onCheckedChange={() => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, enabled: !item.enabled } : item) })} /></Tooltip>
                      <Tooltip label="删除 Agent" description="删除这套本机 Agent 配置。" status="warning" placement="top"><button className="icon-btn" aria-label="删除自定义 Agent" onClick={() => updateAgentSettings({ customAgents: agentSettings.customAgents.filter(item => item.id !== agent.id) })}><I name="i-x" size={12} /></button></Tooltip>
                    </div>
                    <input aria-label="Agent 描述" value={agent.description} placeholder="适用场景，例如：专门做安全审查" onChange={event => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, description: event.target.value } : item) })} />
                    <textarea aria-label="Agent 系统指令" value={agent.instructions} placeholder="角色、工作流程、输出要求和约束…" rows={5} onChange={event => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, instructions: event.target.value } : item) })} />
                    <div className="agent-profile-options">
                      <BoundedSelect aria-label="Agent 模型供应商" value={agent.providerId} onChange={event => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, providerId: event.target.value, model: '' } : item) })}><option value="">沿用当前供应商</option>{getConfiguredProviderIds().map(id => <option key={id} value={id}>{providerById(id).name}</option>)}</BoundedSelect>
                      <BoundedSelect aria-label="Agent 模型" value={agent.model} disabled={!agent.providerId} onChange={event => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, model: event.target.value } : item) })}><option value="">沿用当前模型</option>{models.map(model => <option key={model} value={model}>{model}</option>)}</BoundedSelect>
                      <BoundedSelect aria-label="Agent 思考强度" value={agent.reasoningLevel === 'inherit' || thinkingCapability.kind !== 'effort' ? 'inherit' : selectedReasoningLevel(thinkingCapability, agent.reasoningLevel)} onChange={event => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, reasoningLevel: event.target.value as 'inherit' | PowerLevel } : item) })}><option value="inherit">沿用当前模型思考设置</option>{thinkingCapability.levels.map(level => <option key={level} value={level}>{level}</option>)}</BoundedSelect>
                    </div>
                    <SettingTip label="工具白名单" description="不勾选时允许 Agent 使用全部工具。"><div className="lbl">工具白名单</div></SettingTip>
                    <div className="skill-binding-grid tool-binding-grid">{AGENT_TOOL_DEFINITIONS.map(tool => <label key={tool.name}><input type="checkbox" checked={agent.allowedTools.includes(tool.name)} onChange={() => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, allowedTools: item.allowedTools.includes(tool.name) ? item.allowedTools.filter(name => name !== tool.name) : [...item.allowedTools, tool.name] } : item) })} /> {tool.name}</label>)}</div>
                    <div className="skill-binding-grid">
                      {agentSettings.userSkills.filter(skill => skill.enabled).map(skill => <label key={skill.id}><input type="checkbox" checked={agent.skillIds.includes(skill.id)} onChange={() => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, skillIds: item.skillIds.includes(skill.id) ? item.skillIds.filter(id => id !== skill.id) : [...item.skillIds, skill.id] } : item) })} /> Skill：{skill.name}</label>)}
                      {agentSettings.mcpServers.filter(server => server.enabled).map(server => <label key={server.id}><input type="checkbox" checked={agent.mcpServerIds.includes(server.id)} onChange={() => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, mcpServerIds: item.mcpServerIds.includes(server.id) ? item.mcpServerIds.filter(id => id !== server.id) : [...item.mcpServerIds, server.id] } : item) })} /> MCP：{server.name}</label>)}
                    </div>
                    <div className="sub">子 Agent 分发</div>
                    <div className="agent-subagent-row">
                      <Tooltip label="允许作为子 Agent 分发" description="开启后主 Agent 可用 dispatch_subagents 指定此档位派生子任务。子任务只继承此档位的指令与工具白名单，且仍受父任务授权收窄；默认关闭。"><label><input type="checkbox" checked={agent.subagentEnabled} onChange={() => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, subagentEnabled: !item.subagentEnabled } : item) })} /> 可被分发为子 Agent</label></Tooltip>
                      <Tooltip label="子任务迭代上限" description="该档位派生的子任务最多执行几轮工具调用；实际取此值与父任务预算的较小值，上限 8。"><label>迭代上限 <input type="number" min={SUBAGENT_MIN_ROUNDS} max={SUBAGENT_MAX_ROUNDS} value={agent.subagentMaxRounds} disabled={!agent.subagentEnabled} onChange={event => updateAgentSettings({ customAgents: agentSettings.customAgents.map(item => item.id === agent.id ? { ...item, subagentMaxRounds: clampSubagentRounds(Number(event.target.value)) } : item) })} /></label></Tooltip>
                    </div>
                    {agent.subagentEnabled && !agent.instructions.trim() && <p role="alert" className="agent-subagent-warning">系统指令为空，此档位不会进入分发清单；请先填写指令。</p>}
                  </div>;
                })}
              </div>
              </SettingsDisclosure>)}
              {showAdvancedTabs && (
              <SettingsDisclosure className="agent-settings-group" label="斜杠命令" icon="i-terminal">

              <div className="settings-section-head custom-skills-head">
                <div><SettingTip label="斜杠命令" description="内置 explain、fix、test、review、commit、init；自定义命令可覆盖同名内置命令。" placement="right"><div className="lbl">斜杠命令 <span className="cap-count">{agentSettings.userCommands.length + 6}</span></div></SettingTip></div>
                <div className="settings-section-actions">
                  <Tooltip label={agentSettings.commandsEnabled ? '停用斜杠命令' : '启用斜杠命令'} description="控制输入框是否解析和提示斜杠命令。" placement="top"><Switch checked={agentSettings.commandsEnabled} aria-label="启用斜杠命令" onCheckedChange={() => updateAgentSettings({ commandsEnabled: !agentSettings.commandsEnabled })} /></Tooltip>
                  <Tooltip label="新建斜杠命令" description="创建一条本机自定义工作流；提示词可使用 $ARGUMENTS 插入命令参数。" placement="left"><button className="btn" type="button" onClick={() => updateAgentSettings({ userCommands: [...agentSettings.userCommands, newUserCommand()] })}>+ 新建命令</button></Tooltip>
                </div>
              </div>
              <div className="custom-skill-list">
                {agentSettings.userCommands.map(command => (
                  <div className="custom-skill-card" key={command.id}>
                    <div className="custom-skill-head">
                      <input aria-label="斜杠命令名称" value={command.name} placeholder="命令名称，例如 deploy" onChange={event => updateAgentSettings({ userCommands: agentSettings.userCommands.map(item => item.id === command.id ? { ...item, name: event.target.value.replace(/[^A-Za-z0-9_-]/g, '') } : item) })} />
                      <Tooltip label={command.enabled ? '停用命令' : '启用命令'} description="停用后不会在输入框提示或执行。" placement="top"><Switch checked={command.enabled} aria-label="启用自定义命令" onCheckedChange={() => updateAgentSettings({ userCommands: agentSettings.userCommands.map(item => item.id === command.id ? { ...item, enabled: !item.enabled } : item) })} /></Tooltip>
                      <Tooltip label="删除命令" description="删除这条本机自定义斜杠命令。" status="warning" placement="top"><button className="icon-btn" aria-label="删除自定义命令" onClick={() => updateAgentSettings({ userCommands: agentSettings.userCommands.filter(item => item.id !== command.id) })}><I name="i-x" size={12} /></button></Tooltip>
                    </div>
                    <input aria-label="斜杠命令描述" value={command.description} placeholder="简短描述" onChange={event => updateAgentSettings({ userCommands: agentSettings.userCommands.map(item => item.id === command.id ? { ...item, description: event.target.value } : item) })} />
                    <textarea aria-label="斜杠命令提示词" value={command.prompt} placeholder={'完整任务提示词；使用 $ARGUMENTS 插入用户参数'} rows={4} onChange={event => updateAgentSettings({ userCommands: agentSettings.userCommands.map(item => item.id === command.id ? { ...item, prompt: event.target.value } : item) })} />
                  </div>
                ))}
              </div>
              </SettingsDisclosure>)}
              {showAdvancedTabs && (
              <SettingsDisclosure className="agent-settings-group" label="自动化 Hooks" icon="i-process">

              <div className="settings-section-head custom-skills-head">
                <div><SettingTip label="Hooks" description="在 Agent 生命周期节点运行项目文件夹命令；使用环境变量读取事件上下文。" placement="right"><div className="lbl">Hooks <span className="cap-count">{agentSettings.hooks.length}</span></div></SettingTip></div>
                <div className="hook-actions">
                  <Tooltip label={agentSettings.hooksEnabled ? '关闭 Hooks' : '启用 Hooks'} description="总开关关闭时不会运行任何 Hook。每条 Hook 还需要单独启用。" placement="top"><Switch checked={agentSettings.hooksEnabled} aria-label="启用 Hooks" onCheckedChange={() => updateAgentSettings({ hooksEnabled: !agentSettings.hooksEnabled })} /></Tooltip>
                  <Tooltip label="新建 Hook" description="创建一条默认停用的生命周期命令。" placement="left"><button className="btn" type="button" onClick={() => updateAgentSettings({ hooks: [...agentSettings.hooks, newAgentHook()] })}>+ 新建 Hook</button></Tooltip>
                </div>
              </div>
              <div className="custom-skill-list">
                {agentSettings.hooks.map(hook => (
                  <div className="custom-skill-card" key={hook.id}>
                    <div className="custom-skill-head">
                      <input aria-label="Hook 名称" value={hook.name} placeholder="Hook 名称" onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, name: event.target.value } : item) })} />
                      <Tooltip label={hook.enabled ? '停用 Hook' : '启用 Hook'} description="启用后会在所选事件发生时自动运行。" placement="top"><Switch checked={hook.enabled} aria-label="启用 Hook" onCheckedChange={() => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, enabled: !item.enabled } : item) })} /></Tooltip>
                      <Tooltip label="删除 Hook" description="删除这条本机 Hook 配置。" status="warning" placement="top"><button className="icon-btn" aria-label="删除 Hook" onClick={() => updateAgentSettings({ hooks: agentSettings.hooks.filter(item => item.id !== hook.id) })}><I name="i-x" size={12} /></button></Tooltip>
                    </div>
                    {hook.kind !== 'mcp_tool' && hook.kind !== 'prompt' && hook.kind !== 'agent' && <input aria-label="Hook 地址" value={hook.command} placeholder={hook.kind === 'http' ? 'https://example.com/hook' : '项目文件夹命令，例如：npm run lint'} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, command: event.target.value } : item) })} />}
                    <div className="hook-options">
                      <BoundedSelect aria-label="Hook 类型" value={hook.kind} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, kind: normalizeHookKind(event.target.value) } : item) })}>{(Object.entries(HOOK_KIND_LABELS) as [HookKind, string][]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</BoundedSelect>
                      <BoundedSelect aria-label="Hook 事件" value={hook.event} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, event: event.target.value as HookEvent } : item) })}>{(Object.entries(HOOK_EVENT_LABELS) as [HookEvent, string][]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</BoundedSelect>
                      <label>超时 <input aria-label="Hook 超时秒数" type="number" min={1} max={600} value={hook.timeoutSeconds} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, timeoutSeconds: Math.min(600, Math.max(1, Number(event.target.value) || 1)) } : item) })} /> 秒</label>
                      <BoundedSelect aria-label="Hook 失败策略" value={hook.failurePolicy} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, failurePolicy: event.target.value === 'block' ? 'block' : 'continue' } : item) })}><option value="continue">失败后继续</option><option value="block">失败时阻止</option></BoundedSelect>
                    </div>
                    {hook.kind === 'http' && <div className="hook-options">
                      <BoundedSelect aria-label="Hook 请求方法" value={hook.httpMethod} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, httpMethod: event.target.value } : item) })}>{['POST', 'PUT', 'PATCH'].map(method => <option key={method} value={method}>{method}</option>)}</BoundedSelect>
                      <input aria-label="Hook 请求头" value={hook.httpHeaders} placeholder="每行一个：Authorization: Bearer …" onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, httpHeaders: event.target.value } : item) })} />
                    </div>}
                    {hook.kind === 'mcp_tool' && <div className="hook-options">
                      <BoundedSelect aria-label="Hook MCP Server" value={hook.mcpServerId} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, mcpServerId: event.target.value } : item) })}>
                        <option value="">选择 MCP Server…</option>
                        {hook.mcpServerId && !agentSettings.mcpServers.some(server => server.id === hook.mcpServerId) && <option value={hook.mcpServerId}>{hook.mcpServerId}（已移除）</option>}
                        {agentSettings.mcpServers.filter(server => server.enabled).map(server => <option key={server.id} value={server.id}>{server.name}</option>)}
                      </BoundedSelect>
                      <input aria-label="Hook MCP 工具名" value={hook.mcpToolName} placeholder="工具名，例如：notify" onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, mcpToolName: event.target.value } : item) })} />
                    </div>}
                    {hook.kind === 'mcp_tool' && <textarea aria-label="Hook MCP 附加参数" value={hook.mcpArguments} rows={2} placeholder={'附加参数（JSON 对象，可选）\n例如：{"channel":"#alerts"}'} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, mcpArguments: event.target.value } : item) })} />}
                    {hook.kind === 'prompt' && <textarea aria-label="Hook 提示文本" value={hook.promptText} rows={3} placeholder={'事件发生时注入给模型的提示文本。\n例如：提交前请先检查是否遗留调试代码。'} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, promptText: event.target.value } : item) })} />}
                    {hook.kind === 'agent' && <BoundedSelect aria-label="Hook Agent 档位" value={hook.agentProfileId} onChange={event => updateAgentSettings({ hooks: agentSettings.hooks.map(item => item.id === hook.id ? { ...item, agentProfileId: event.target.value } : item) })}>
                      <option value="">选择自定义 Agent 档位…</option>
                      {hook.agentProfileId && !agentSettings.customAgents.some(agent => agent.id === hook.agentProfileId) && <option value={hook.agentProfileId}>{hook.agentProfileId}（已移除）</option>}
                      {agentSettings.customAgents.filter(agent => agent.enabled).map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                    </BoundedSelect>}
                  </div>
                ))}
              </div>
              <div className="mm-adv-tip"><TipText label="Hook 上下文与类型说明" description="上下文通过 CODEGHOST_HOOK_EVENT、CODEGHOST_PROVIDER、CODEGHOST_MODEL、CODEGHOST_TOOL_NAME、CODEGHOST_TOOL_SUCCESS、CODEGHOST_ERROR 提供，不会把完整对话写入环境变量。HTTP 与 MCP 工具 Hook 收到同样的 JSON 事件体（HTTP 为请求体，MCP 为工具参数）；MCP 工具返回 JSON 对象时可直接给出 permissionDecision / additionalContext 等决策字段。「注入提示」把固定文本加进上下文，无副作用；「子 Agent 评估」让所选自定义档位以只读子任务身份评估事件并把报告交回主任务。">Hook 说明</TipText></div>
              <div className="mm-adv-tip">Hook 命令只在当前会话项目文件夹内运行，Windows 下隐藏命令行窗口，超时会终止。只读子 Agent 与安全分项重试不会运行未隔离的命令 Hook。</div>
              </SettingsDisclosure>)}
            </div>
          )}
          {settingsTab === 'language' && (
            <div className="set-sec agent-settings-pane">
              <CodeIntelligenceSettings workspacePath={state.workspacePath} />
              <SettingsDisclosure label="项目验证命令与支持范围"><LanguageSupportSettings workspacePath={state.workspacePath}/></SettingsDisclosure>
              <LocalComponentSettings workspacePath={state.workspacePath} />
              <LanguageServerManager workspacePath={state.workspacePath} servers={agentSettings.languageServers}
                onMcp={() => setSettingsTab('skills')}
                onChange={servers => {
                  let next=agentSettings;
                  for(const server of agentSettings.languageServers)if(!servers.some(item=>item.id===server.id))next={...next,...removeLanguageServer(next,server.id)};
                  updateAgentSettings({...next,languageServers:servers});
                }}/>
            </div>
          )}
          {settingsTab === 'search' && (
            <SearchSettings settings={agentSettings} onChange={updateAgentSettings} />
          )}

          {settingsTab === 'diagnostics' && (
            <div className="support-pane flex min-w-0 flex-col gap-4 pb-2">
              <RecoverySettings />
              <DiagnosticsSection title="诊断与沙箱" icon={Activity} actions={<>
                <Tooltip label="运行诊断" description="检查官网 HTTPS、发布清单、Git、本地数据目录和项目授权。" placement="bottom"><button className="btn primary" type="button" disabled={runningDiagnostics} onClick={() => void runDiagnostics()}>{runningDiagnostics ? '诊断中…' : '运行诊断'}</button></Tooltip>
                <Tooltip label="导出支持报告" description="保存诊断结果为本地 JSON 文件。" placement="bottom"><button className="btn" type="button" disabled={!diagnostics || exportingDiagnostics} onClick={() => void exportDiagnostics()}>{exportingDiagnostics ? '导出中…' : '导出报告'}</button></Tooltip>
              </>}>
                {diagnostics && <>
                  <p className="text-sm text-muted">{diagnostics.appVersion} · {diagnostics.platform} {diagnostics.architecture} · {new Date(diagnostics.generatedAt * 1000).toLocaleString('zh-CN', { hour12: false })}</p>
                  <ul className="m-0 list-none divide-y divide-[var(--border-subtle)] p-0">
                    {diagnostics.checks.map(item => <li className="flex items-start gap-3 py-2.5" key={item.id}>
                      <span className={`support-check-status ${item.status}`}>{item.status === 'passed' ? '正常' : item.status === 'warning' ? '提醒' : '失败'}</span>
                      <div className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]"><strong>{item.label}</strong><p className="text-muted">{item.detail}</p></div>
                      {item.latencyMs != null && <small className="shrink-0 font-mono text-muted">{item.latencyMs} ms</small>}
                    </li>)}
                  </ul>
                </>}
                <HelpDetails label="支持报告内容与隐私"><p>报告包含检查状态、耗时、版本、平台架构、是否设置代理，以及近 14 天接入点计数（最多 500 个日桶，超出时标明省略数量）。供应商与模型只用编号表示。报告不会包含任何凭据、代理值、目录路径、提示词、源码或模型回复。导出后保存到本机。</p></HelpDetails>
              <SettingsDisclosure label="受控模式命令沙箱" icon="i-official-direct">
                <SettingRow title="命令隔离" description="适用于受控执行模式，状态由本机检查确认。">
                <span className="flex items-center gap-2 text-sm text-muted" role="status">
                  <span aria-hidden="true" className={`size-1.5 rounded-full ${sandboxStatus ? (sandboxStatus.available && sandboxStatus.enabled ? 'bg-[var(--green)]' : 'bg-[var(--red)]') : 'bg-current'}`} />
                  {sandboxBusy ? '切换中…' : !sandboxStatus ? '检测中…' : !sandboxStatus.available ? '不可用' : sandboxStatus.enabled ? '已开启' : '已关闭'}
                </span>
                <Switch aria-label="受控模式命令沙箱" checked={Boolean(sandboxStatus?.available && sandboxStatus.enabled)}
                  disabled={!sandboxStatus?.available || sandboxBusy} onCheckedChange={enabled => void toggleCommandSandbox(enabled)} />
                </SettingRow>
                {(sandboxError || !sandboxStatus?.available && sandboxStatus?.reason) && <p role="alert" className="text-sm text-[var(--red)]">{sandboxError || sandboxStatus?.reason}</p>}
                <HelpDetails label="权限与隔离边界">
                  <p>沙箱适用于“先出计划”和“边问边审”的命令调用。“放手去做”使用当前账号权限。许愿沿用当前授权方式。托管终端和 PTY 有各自的权限边界。</p>
                  {sandboxStatus && <p>{sandboxStatus.capability_note} · 启动失败时{sandboxStatus.failure_policy === 'refuse' ? '拒绝执行' : '按配置降级'}</p>}
                </HelpDetails>
              </SettingsDisclosure>
              </DiagnosticsSection>
              <DevelopmentReadiness />
              <ExecutionLogSettings productVersion={CURRENT_VERSION} />
              <ModelTraceSettings productVersion={CURRENT_VERSION} />
            </div>
          )}
          {settingsTab === 'shortcuts' && (
            <div className="set-sec shortcut-settings-pane">
              <div className="settings-section-head">
                <Tooltip label="恢复默认快捷键" description="恢复命令面板、创建会话和设置入口的默认组合键，清除其他自定义组合。" placement="left"><button className="btn ghost shortcut-reset" type="button" onClick={() => { setShortcutSettingsState(resetShortcutSettings()); setRecordingShortcut(null); toast('快捷键已恢复默认值'); }}>恢复默认</button></Tooltip>
              </div>
              <input className="settings-search shortcut-search" type="search" aria-label="搜索快捷键" placeholder="搜索操作" value={shortcutQuery} onChange={event => setShortcutQuery(event.target.value)} />
              <div className="shortcut-list">
                {SHORTCUT_DEFINITIONS.filter(item => (item.label + item.description).toLowerCase().includes(shortcutQuery.trim().toLowerCase())).map(item => (
                  <div className="shortcut-row" key={item.id}>
                    <Tooltip label={item.label} description={item.description}><strong>{item.label}</strong></Tooltip>
                    <Tooltip label={recordingShortcut === item.id ? '等待输入组合键' : `修改“${item.label}”快捷键`} description="点击后按下包含 Ctrl、Alt 或 Meta 的组合键；按 Esc 取消。" placement="left"><button className={`shortcut-capture ${recordingShortcut === item.id ? 'recording' : ''} ${!shortcutSettings[item.id] ? 'unbound' : ''}`} type="button" onClick={() => setRecordingShortcut(item.id)} onBlur={() => setRecordingShortcut(current => current === item.id ? null : current)} onKeyDown={event => { if (recordingShortcut === item.id) captureShortcut(item.id, event); }}>{recordingShortcut === item.id ? '请按键…' : shortcutSettings[item.id] || '未绑定'}</button></Tooltip>
                    <Tooltip label={`清除“${item.label}”快捷键`} description={item.id === 'palette' ? '清除后仍可使用 Ctrl+Shift+P 打开命令面板。' : '清除后该操作仍可从命令面板或界面按钮执行。'} placement="left"><button className="icon-btn shortcut-clear" type="button" aria-label={`清除“${item.label}”快捷键`} disabled={!shortcutSettings[item.id]} onClick={() => { setShortcutSettingsState(setShortcut(item.id, '')); setRecordingShortcut(null); }}><I name="i-x" size={11} /></button></Tooltip>
                  </div>
                ))}
              </div>
              {!SHORTCUT_DEFINITIONS.some(item => (item.label + item.description).toLowerCase().includes(shortcutQuery.trim().toLowerCase())) && <p className="settings-empty">没有匹配的快捷键</p>}
            </div>
          )}
          {settingsTab === 'about' && (
            <div className="about-pane">
              <AboutUpdate onBackground={() => dispatch({ type: 'SET', payload: { modalSettings: false } })} />

              {VERSION_HISTORY.length > 1 && <div className="about-history-head">
                <div><h3>历史版本更新</h3></div>
                <span>{Math.max(0, VERSION_HISTORY.length - 1)} 个历史版本</span>
              </div>}
              <VersionHistory entries={VERSION_HISTORY.slice(1)} />
              <HelpDetails label="版本编号说明"><p>从 CodeGhost Git 产品提交自动生成，首个版本为 v0.0.0.1。每个功能、修复、性能、安全或体验提交对应一个产品版本，从 v0.0.0.1 连续递增；打包提交不会重复占用版本号。底层 Tauri 安装兼容版本仍遵循三段式 SemVer。</p></HelpDetails>
            </div>
          )}
    </SettingsWorkspaceFrame>
  );
}

export function ModalCtx() {
  const state = useAppState(['ctxMax']);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const [val, setVal] = useState(() => String(state.ctxMax));
  const close = () => dispatch({ type: 'SET', payload: { modalCtx: false } });
  const dialogRef = useDialogFocus<HTMLDivElement>(true, close);

  const ok = () => {
    const n = parseContextLimit(val);
    if (n !== null) {
      dispatch({ type: 'SET', payload: { ctxMax: n, modalCtx: false } });
      toast('对话上限已设为 ' + fmtTok(n));
    } else {
      toast('请输入1,000至2,000,000之间的整数。');
    }
  };

  return (
    <div className="modal-mask" onClick={close}>
      <div ref={dialogRef} className="modal modal-sm" role="dialog" aria-modal="true" aria-labelledby="context-settings-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title" id="context-settings-title">对话上限</span>
          <div className="flex-sp" />
          <Tooltip label="关闭窗口" description="放弃本次输入，保持原来的对话上限。" shortcut="Esc" placement="bottom">
            <button className="icon-btn" aria-label="关闭窗口" onClick={close}>
              <I name="i-x" size={14} />
            </button>
          </Tooltip>
        </div>
        <div className="modal-body">
          <Tooltip label="可参考的信息上限" description="决定模型能同时参考多少信息。" placement="right">
            <label className="ctx-label-input" htmlFor="context-limit">可参考的信息量</label>
          </Tooltip>
          <input
            type="text"
            inputMode="numeric"
            aria-label="对话上限数值"
            aria-describedby="context-limit-hint"
            aria-invalid={parseContextLimit(val) === null}
            id="context-limit"
            className="ctx-input"
            value={val}
            data-dialog-initial
            onChange={(e) => setVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) ok();
              if (e.key === 'Escape') close();
            }}
          />
          <div className="ctx-presets" role="group" aria-label="常用对话上限">
            {CONTEXT_PRESETS.map(item => <Tooltip key={item.value} label={`填入 ${item.value.toLocaleString()}`} description="可继续修改，保存后生效。">
              <button type="button" className="ctx-preset" aria-pressed={Number(val) === item.value} onClick={() => setVal(String(item.value))}>{item.label}</button>
            </Tooltip>)}
          </div>
          <div className="ctx-hint" id="context-limit-hint">
            <div><span>当前上限 {state.ctxMax.toLocaleString()}</span><span>范围 1,000 至 2,000,000</span></div>
            <p>接近上限会整理较早对话记忆，不改变模型限制。</p>
          </div>
        </div>
        <div className="modal-foot">
          <Tooltip label="取消修改" description="放弃本次输入，保持原来的对话上限。" placement="top">
            <button className="btn btn-secondary" onClick={close}>
              取消
            </button>
          </Tooltip>
          <Tooltip label="保存对话上限" description="保存这个数值。" shortcut="Enter" placement="top">
            <button className="btn btn-primary" onClick={ok}>
              确定
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

export { Toast } from './Toast';
