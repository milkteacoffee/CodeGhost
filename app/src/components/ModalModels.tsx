// ══════════════════════════════════════════════════
// 设置内模型配置：供应商列表 + 详情配置
// 历史聚合组件保留既有草稿/凭据/路由合同；展示控件逐步抽出，暂不拆分副作用以免改变保存边界。
// ══════════════════════════════════════════════════
import { Switch } from './ui/Switch';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppSnapshot, useAppState, useAppDispatch, useToast } from '../store/store';
import { PROVIDERS, providerById } from '../data/providers';
import { getApiKey, getBailianPlanBaseUrl, getBailianPlanKind, isBailianPlanApiKey, setApiKey } from '../api/keyring';
import { desktopGatewayPresets, gatewayAddress, isUnusedGatewayPlaceholder, openSubscriptionGateway, type SubscriptionGateway } from '../api/subscriptionGateways';
import { createCustomRelay, getConfiguredModels, getModelHealth, getModelRoutingConfig, getProviderOverride, listCustomRelayIds, removeCustomRelay, saveModelRoutingConfig, saveProviderOverride, getFailureCount, resetProviderFailure, buildModelEndpoint, normalizeModelBaseUrl, getEffectiveProtocol, createRelayGroup, listRelayGroupIds, type ModelProtocol, type ModelPricing, type ModelRouteTarget, type ModelRoutingConfig } from '../api/providerConfig';
import { I } from './Icons';
import { SettingTip, TipText, Tooltip } from './Tooltip';
import { BoundedSelect } from './BoundedSelect';
import { SegmentedControl } from './SegmentedControl';
import { Input } from './ui/Input';
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from './ui/Field';
import { InputGroup, InputGroupAddon, InputGroupInput } from './ui/InputGroup';
import { Button } from './ui/Button';
import { ProviderMark } from './ProviderMark';
import { getEndpointHealth } from '../api/providerHealth';
import { listFailoverTraces } from '../api/providerFailover';
import { streamUnsavedConfigurationProbe } from '../api/chat';
import { testUnsavedDevelopmentCapability } from '../api/developmentProbe';
import { probeEvidenceText, type ModelProbeEvidence } from '../api/modelProbeEvidence';
import { ProviderHealthOverview } from './ProviderHealthOverview';
import { GenerationHealthOverview } from './GenerationSettings';
import { saveGenerationEndpoints } from '../api/generation/registry';
import { getEffectiveBaseUrl } from '../api/providerConfig';
import { mergeModelGenerationEndpoints, type ModelGenerationDraft } from '../api/modelGenerationConfig';
import { SettingsDrawer } from './SettingsDrawer';
import { ModelSettingsDrawer } from './ModelSettingsDrawer';
import { StandaloneModelSettings } from './StandaloneModelSettings';
import { AdvancedFailoverSettings } from './AdvancedFailoverSettings';
import { ConfigFailureNotice } from './ConfigFailureNotice';
import { presentConfigFailure, type ConfigFailurePresentation } from '../api/configFailurePresentation';
import type { ModelCapabilities } from '../api/providerConfig';
import { ModelPricingSettings } from './ModelPricingSettings';
import { parsePricingDraft, toPricingDraft, type PricingDraft } from '../api/modelPricing';
import { flushPersistentKv } from '../api/persistentKv';
import { getProviderConnectionName, getProviderName, getProviderRootId, validateKeyGroupName } from '../api/providerKeyGroups';
import { ProviderKeyGroupSettings } from './ProviderKeyGroupSettings';
import { modelOutputProfile, readModelGenerationEndpoints } from '../api/modelOutput';
import { isModelOutputType, normalizedModelOutputTypes } from '../api/modelOutputTypes';
import { modelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { ModelSettingsRow } from './ModelSettingsRow';
import { ModelConnectionTests } from './ModelConnectionTest';
import { useProbeConfirmation } from './ModelProbeConfirmation';
import { modelBaseUrlInput, modelHttpConsentOrigin, prepareModelCatalog } from '../api/modelCatalogDiscovery';
import { useModelCatalogDiscovery } from './useModelCatalogDiscovery';
import { savedSettingsModels, uniqueModelProviders } from '../api/modelSettingsPresentation';
import { SettingsDisclosure } from './SettingsDisclosure';
import { LocalModelSettings } from './LocalModelSettings';
import { isLocalModelProvider, LOCAL_MODEL_SERVICES } from '../api/localModelServices';
import { Cloud, HardDrive, Network, Plus, Trash2 } from 'lucide-react';
import { AddModelDialog, ModelFormDialog } from './ModelFormDialog';
import { ActionButton } from './ActionTooltip';
import './model-settings.css';
import { MODEL_AUTO_SAVE_DELAY_MS, useAutoSave, type SaveLeaveGuard } from './useAutoSave';
import { AutoSaveIndicator } from './AutoSaveIndicator';
import { getReasoningCapability } from '../api/modelReasoning';
import { PromptEnhancementSettingsBoundary, PromptEnhancementSettingsCard } from './PromptEnhancementSettings';
import { ExternalAgentSettings } from './ExternalAgentSettings';

export function ModalModels({ onBeforeLeave, quickConnect = false }: { onBeforeLeave?: SaveLeaveGuard; advanced?: boolean; quickConnect?: boolean } = {}) {
  const [customAddress, setCustomAddress] = useState(false);
  const state = useAppState(['mmProvider', 'model', 'providerId', 'settingsModelFocus', 'workspacePath', 'draftWorkspacePath', 'sessionId']);
  const [cliTab, setCliTab] = useState(false);
  const providerListRef = useRef<HTMLElement>(null);
  const dispatch = useAppDispatch();
  const getAppSnapshot = useAppSnapshot();
  const toast = useToast();
  const [initialFocus] = useState(() => ({ providerId: state.mmProvider, field: state.settingsModelFocus }));
  const pendingFocus = useRef(initialFocus.field);
  const [localTab, setLocalTab] = useState(isLocalModelProvider(state.mmProvider));
  const [localBusy, setLocalBusy] = useState(false);
  const [standaloneId, setStandaloneId] = useState('');
  const cloudProviderId = isLocalModelProvider(state.mmProvider) ? 'oneapi' : state.mmProvider;
  const [generationDrafts, setGenerationDrafts] = useState<Record<string, ModelGenerationDraft>>({});
  const [keyInput, setKeyInput] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [nativeOutput, setNativeOutput] = useState(true);
  const [insecureHttpOrigin, setInsecureHttpOrigin] = useState('');
  const [protocol, setProtocol] = useState<ModelProtocol>('openai');
  const [protocolUrls, setProtocolUrls] = useState<Partial<Record<ModelProtocol, string>>>({});
  const [enhancementOpen, setEnhancementOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const autoSave = useAutoSave(MODEL_AUTO_SAVE_DELAY_MS);
  const [configRevision, setConfigRevision] = useState(0);
  const [groupName, setGroupName] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [manualModels, setManualModels] = useState<string[]>([]);
  const [modelCapabilities, setModelCapabilities] = useState<Record<string, ModelCapabilities>>({});
  const [editingModel, setEditingModel] = useState<{ providerId: string; model: string } | null>(null);
  const [catalogCapabilities, setCatalogCapabilities] = useState<Record<string, ModelCapabilities>>({});
  const [baseUrlTouched, setBaseUrlTouched] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [manualModelOpen, setManualModelOpen] = useState(false);
  const [addingProvider, setAddingProvider] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState('');
  const [configured, setConfigured] = useState<Record<string, boolean>>({});
  const [keyPresence, setKeyPresence] = useState<Record<string, boolean>>({});
  const [headerRows, setHeaderRows] = useState<Array<{ key: string; value: string }>>([{ key: '', value: '' }]);
  const [selectedModel, setSelectedModel] = useState('');
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [pricingDrafts, setPricingDrafts] = useState<Record<string, PricingDraft>>({});
  const [balance, setBalance] = useState('');
  const [lowBalanceLimit, setLowBalanceLimit] = useState('');
  const [failureCounts, setFailureCounts] = useState<Record<string, number>>({});
  const [customRelayIds, setCustomRelayIds] = useState<string[]>(() => listCustomRelayIds());
  const [displayName, setDisplayName] = useState('');
  const [credentialScanError, setCredentialScanError] = useState('');
  const [selectedCredentialError, setSelectedCredentialError] = useState('');
  const [loadedCredentialProvider, setLoadedCredentialProvider] = useState('');
  const loadedCredential = useRef({ providerId: '', key: '' });
  const savedDraftRef = useRef<{ providerId: string; value: string } | null>(null);
  const scheduledDraftRef = useRef('');
  const resetDraftRef = useRef(false);
  const draftIdentity = JSON.stringify({ nativeOutput, keyInput, baseUrl, insecureHttpOrigin, protocol, protocolUrls, groupName, displayName, headerRows,
    selectedModel, selectedModels, pricingDrafts, generationDrafts, balance, lowBalanceLimit, modelCapabilities, customModel });
  const [showRouting, setShowRouting] = useState(false);
  const [routing, setRouting] = useState<ModelRoutingConfig>(() => getModelRoutingConfig());
  const [testing, setTesting] = useState(false);
  const [modelTesting, setModelTesting] = useState(false);
  const [failure, setFailure] = useState<ConfigFailurePresentation | null>(null);
  const [failureSource, setFailureSource] = useState<'catalog' | 'connection' | 'development' | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const baseUrlRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const reasoningRef = useRef<HTMLButtonElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  // 每次测试/拉取递增，配合供应商 id 判断异步返回是否仍属于当前这一次操作。
  const runTokenRef = useRef(0);
  const providerIdRef = useRef(state.mmProvider);
  const isCurrentRun = (token: number, providerId: string) => runTokenRef.current === token && providerIdRef.current === providerId;
  const [, refreshHealth] = useState(0);
  useEffect(() => {
    if (state.settingsModelFocus) dispatch({ type: 'SET', payload: { settingsModelFocus: undefined } });
  }, [dispatch, state.settingsModelFocus]);
  useEffect(() => {
    const refresh = () => refreshHealth(value => value + 1);
    window.addEventListener('codeghost:provider-health', refresh);
    window.addEventListener('codeghost:failover-trace', refresh);
    window.addEventListener('codeghost:provider-stats', refresh);
    window.addEventListener('codeghost-generation-changed', refresh);
    return () => {
      window.removeEventListener('codeghost:provider-health', refresh);
      window.removeEventListener('codeghost:failover-trace', refresh);
      window.removeEventListener('codeghost:provider-stats', refresh);
      window.removeEventListener('codeghost-generation-changed', refresh);
    };
  }, []);

  const allProviders = [
    ...PROVIDERS.filter(provider => !isLocalModelProvider(provider.id)),
    ...customRelayIds.filter(id => !PROVIDERS.some(provider => provider.id === id)).map(providerById),
  ];

  useEffect(() => {
    let alive = true;
    setCredentialScanError('');
    Promise.all(allProviders.map(async (provider) => {
      const key = await getApiKey(provider.id);
      const hasKey = Boolean(key.trim());
      const override = getProviderOverride(provider.id);
      const complete = provider.type === 'relay'
        ? hasKey && Boolean((override.baseUrl || '').trim()) && Boolean(getConfiguredModels(provider).length)
        : hasKey && Boolean(getConfiguredModels(provider).length);
      return { id: provider.id, complete, hasKey };
    }))
      .then((entries) => {
        if (!alive) return;
        setConfigured(Object.fromEntries(entries.map(entry => [entry.id, entry.complete])));
        setKeyPresence(Object.fromEntries(entries.map(entry => [entry.id, entry.hasKey])));
      })
      .catch((error) => {
        if (!alive) return;
        setConfigured({});
        setKeyPresence({});
        setCredentialScanError(error instanceof Error ? error.message : '系统凭据扫描失败');
      });
    setFailureCounts(Object.fromEntries(allProviders.map((provider) => [provider.id, getFailureCount(provider.id)])));
    return () => { alive = false; };
  }, [customRelayIds, configRevision]);

  useEffect(() => {
    if (!failure || failureSource === 'catalog') return;
    failureRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [failure]);

  useEffect(() => {
    providerIdRef.current = state.mmProvider;
    // 切换供应商即作废在途测试，旧返回不再写卡。
    runTokenRef.current += 1;
    setFailure(null);
    setFailureSource(null);
    setTesting(false);
    setBaseUrlTouched(false);
    setModelSearch('');
    setEditingModel(null);
    setManualModelOpen(false);
    let alive = true;
    savedDraftRef.current = null;
    scheduledDraftRef.current = '';
    const selected = providerById(state.mmProvider);
    const override = getProviderOverride(state.mmProvider);
    setKeyInput('');
    setShowKey(false);
    setProtocol(getEffectiveProtocol(state.mmProvider));
    setProtocolUrls(override.protocolBaseUrls || {});
    setGroupName(override.groupName || '默认分组');
    setSelectedCredentialError('');
    setDisplayName(override.displayName || (state.mmProvider === 'oneapi' ? 'OneAPI / NewAPI' : selected.name));
    setBaseUrl(override.baseUrl || (selected.type === 'relay' ? selected.base || '' : ''));
    setNativeOutput(override.nativeOutput !== false);
    setInsecureHttpOrigin(override.insecureHttpOrigin || '');
    setDiscoveredModels([]);
    setManualModels([]);
    setModelCapabilities(override.modelCapabilities ?? {});
    setCatalogCapabilities(override.catalogCapabilities ?? {});
    setGenerationDrafts({});
    const rows = Object.entries(override.headers ?? {}).map(([headerKey, value]) => ({ key: headerKey, value }));
    setHeaderRows(rows.length ? rows : [{ key: '', value: '' }]);
    const configuredModels = savedSettingsModels(override);
    const model = configuredModels.includes(override.flagshipModel?.trim() ?? '')
      ? override.flagshipModel!.trim()
      : configuredModels[0] || '';
    setSelectedModel(model);
    setSelectedModels(configuredModels);
    setCustomModel('');
    const legacyPrices = Object.fromEntries(readModelGenerationEndpoints().filter(endpoint => endpoint.providerId === state.mmProvider && endpoint.pricing)
      .flatMap(endpoint => endpoint.models.map(name => [name, toPricingDraft({ media: endpoint.pricing })])));
    setPricingDrafts({ ...legacyPrices, ...Object.fromEntries(Object.entries(override.pricing ?? {}).map(([name, price]) => [name, toPricingDraft(price)])) });
    setBalance(override.balance === undefined ? '' : String(override.balance));
    setLowBalanceLimit(override.budget === undefined ? '' : String(override.budget));
    getApiKey(state.mmProvider).then((key) => {
      if (!alive) return;
      setKeyInput(key);
      loadedCredential.current = { providerId: state.mmProvider, key };
      setLoadedCredentialProvider(state.mmProvider);
    }).catch((error) => {
      if (alive) {
        setSelectedCredentialError(error instanceof Error ? error.message : '系统凭据读取失败');
        setLoadedCredentialProvider(state.mmProvider);
      }
    });
    return () => { alive = false; };
  }, [state.mmProvider]);

  useEffect(() => {
    if (loadedCredentialProvider !== state.mmProvider) return;
    if (!savedDraftRef.current || resetDraftRef.current) {
      savedDraftRef.current = { providerId: state.mmProvider, value: draftIdentity };
      resetDraftRef.current = false;
    }
  }, [loadedCredentialProvider, state.mmProvider, draftIdentity, configRevision]);
  useEffect(() => () => { runTokenRef.current += 1; providerIdRef.current = ''; }, []);
  const close = async () => {
    if (!localBusy && !deletingRef.current && await autoSave.flush() && !deletingRef.current) dispatch({ type: 'SET', payload: { modalSettings: false } });
  };
  useEffect(() => {
    onBeforeLeave?.(async () => !localBusy && !deletingRef.current && await autoSave.flush() && !deletingRef.current);
    return () => onBeforeLeave?.(undefined);
  });

  const official = PROVIDERS.filter((p) => p.type === 'official');
  const generationEndpoints = readModelGenerationEndpoints();
  const isHiddenGateway = (id: string) => {
    const root = getProviderRootId(id), saved = getProviderOverride(root);
    return saved.subscriptionGateway === 'zcode'
      || isUnusedGatewayPlaceholder(root, saved, keyPresence[root], routing, generationEndpoints, state.providerId);
  };
  const retiredGateway = isHiddenGateway(state.mmProvider);
  useEffect(() => {
    if (retiredGateway) dispatch({ type: 'SET', payload: { mmProvider: 'oneapi' } });
  }, [retiredGateway, dispatch]);
  const thirdParty = allProviders.filter(provider => provider.type === 'relay' && !isHiddenGateway(provider.id));
  const relay = thirdParty.filter(provider => getProviderRootId(provider.id) === provider.id);
  const cur = providerById(cloudProviderId);
  const focusReasoning = initialFocus.providerId === cur.id && typeof initialFocus.field === 'object';
  const standaloneEndpoints = generationEndpoints.filter(endpoint => !endpoint.providerId && !endpoint.managedByModel);
  const standalone = standaloneEndpoints.find(endpoint => endpoint.id === standaloneId);
  const outputProfile = (model: string) => modelOutputProfile(cur.id, model, {
    capabilities: modelCapabilities, catalog: catalogCapabilities, endpoints: generationEndpoints,
  });
  const chatModels = selectedModels.filter(model => outputProfile(model).type === 'text');
  const defaultChatModel = chatModels.includes(selectedModel) ? selectedModel : chatModels[0] || '';
  const reasoningModel = typeof initialFocus.field === 'object' ? initialFocus.field.reasoningModel : '';
  const thinkingModel = chatModels.includes(reasoningModel) ? reasoningModel
    : state.providerId === cur.id && chatModels.includes(state.model) ? state.model : defaultChatModel;
  const rootId = getProviderRootId(cur.id);
  const loadingCredential = loadedCredentialProvider !== cur.id;
  const planBase = cur.id === 'qwen' ? getBailianPlanBaseUrl(keyInput) : '';
  const workspaceKey = cur.id === 'qwen' && keyInput.trim().toLowerCase().startsWith('sk-ws-');
  const gatewayKind = getProviderOverride(cur.id).subscriptionGateway;
  const baseInput = modelBaseUrlInput(baseUrl, gatewayKind ? '' : insecureHttpOrigin);
  if (gatewayKind && baseUrl.trim()) {
    try {
      const address = gatewayAddress(baseInput.value, gatewayKind);
      baseInput.value = address.base;
    } catch (error) {
      baseInput.error = error instanceof Error ? error.message : '请检查订阅网关地址';
    }
  }
  const httpOrigin = gatewayKind ? '' : modelHttpConsentOrigin(baseUrl);
  const normalizedBase = baseInput.value.replace(/\/+$/, '');
  const genericBailianBase = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  const requestEndpoint = baseInput.error || (workspaceKey && normalizedBase === genericBailianBase) ? ''
    : baseUrl.trim() ? buildModelEndpoint(baseInput.value, protocol, insecureHttpOrigin)
    : workspaceKey ? ''
    : planBase ? (protocol === 'openai' ? buildModelEndpoint(planBase, protocol) : '')
    : protocol === (cur.protocol === 'anthropic' ? 'anthropic' : 'openai') ? cur.endpoint || '' : '';
  const modelTestConfig = useMemo(() => ({ providerId: cur.id, baseUrl: requestEndpoint, protocol,
    apiKey: keyInput.trim(), insecureHttpOrigin, headers: headersFromRows(headerRows) }), [cur.id, requestEndpoint, protocol, keyInput, insecureHttpOrigin, headerRows]);
  const connectedProviders = allProviders.filter(provider => configured[provider.id]);
  const routeProviderIds = [
    ...routing.providerOrder.filter(id => connectedProviders.some(provider => provider.id === id)),
  ];
  const routeTargets = connectedProviders.flatMap(provider => {
    const override = getProviderOverride(provider.id);
    return getConfiguredModels(provider).filter(model => modelOutputProfile(provider.id, model, { endpoints: generationEndpoints,
      capabilities: override.modelCapabilities ?? {}, catalog: override.catalogCapabilities ?? {} }).type === 'text')
      .map(model => ({ providerId: provider.id, model }));
  });
  const busy = loadingCredential || saving || testing || deleting;
  useEffect(() => {
    if (busy || !pendingFocus.current || initialFocus.providerId !== cur.id) return;
    if (typeof pendingFocus.current === 'object' && !editingModel && thinkingModel) {
      setEditingModel({ providerId: cur.id, model: thinkingModel });
      return;
    }
    const control = pendingFocus.current === 'name' ? nameRef.current : reasoningRef.current;
    if (!control) return;
    const frame = requestAnimationFrame(() => {
      pendingFocus.current = undefined;
      control.scrollIntoView({ block: 'center' });
      control.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [busy, cur.id, initialFocus.providerId, thinkingModel, editingModel]);
  const catalogDraft = { providerId: cur.id, apiKey: keyInput, protocol,
    baseUrl: gatewayKind ? (baseInput.error ? '' : baseInput.value) : baseUrl,
    insecureHttpOrigin: gatewayKind ? '' : insecureHttpOrigin,
    headers: Object.fromEntries(headerRows.filter(row => row.key.trim() || row.value.trim())
      .map(row => [row.key.trim(), row.value.trim()])) };
  const catalogPreparation = prepareModelCatalog(catalogDraft);
  const discovery = useModelCatalogDiscovery(loadingCredential || selectedCredentialError ? null : catalogDraft, entries => {
    setCatalogCapabilities(Object.fromEntries(entries.map(entry => [entry.id, entry.capabilities])));
    setDiscoveredModels(entries.map(entry => entry.id));
  });
  const discovering = discovery.state.phase === 'loading';
  const probeScope = JSON.stringify([modelTestConfig, defaultChatModel, discovery.revision, cliTab, localTab]);
  const testDisabled = busy || modelTesting || !configured[cur.id] || !requestEndpoint || !modelTestConfig.apiKey || !defaultChatModel;
  const probe = useProbeConfirmation(probeScope, requestEndpoint, protocol, testDisabled);
  const probeScopeRef = useRef(probeScope);
  probeScopeRef.current = probeScope;
  const [checks, setChecks] = useState<Partial<Record<'connection' | 'development', { label: string; evidence?: ModelProbeEvidence }>>>({});
  const activeProbe = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    setChecks({});
    setTesting(false);
    setFailure(null);
    setFailureSource(null);
    return () => {
      activeProbe.current?.abort();
      activeProbe.current = undefined;
    };
  }, [probeScope]);
  const markCheck = (kind: 'connection' | 'development', passed: boolean, evidence?: ModelProbeEvidence) => {
    if (probeScopeRef.current !== probeScope) return;
    const value = (passed ? '已通过' : '未通过') + ' · ' + new Date().toLocaleTimeString();
    setChecks(previous => {
      const other = previous[kind === 'connection' ? 'development' : 'connection']?.evidence;
      const changed = evidence && other && (evidence.route !== other.route
        || evidence.reportedModel && other.reportedModel && evidence.reportedModel !== other.reportedModel);
      return { ...(changed ? {} : previous), [kind]: { label: value, evidence } };
    });
  };
  useEffect(() => {
    if (discovery.state.phase === 'error') {
      setFailure(presentConfigFailure(discovery.state.error, 'catalog', [keyInput, ...headerRows.map(row => row.value)],
        { providerId: cur.id, baseUrl: baseInput.value || cur.base || '' }));
      setFailureSource('catalog');
    } else {
      setFailure(current => failureSource === 'catalog' ? null : current);
    }
  }, [discovery.state]);

  const pick = async (id: string) => {
    if (busy || id === state.mmProvider || !(await autoSave.flush())) return;
    dispatch({ type: 'SET', payload: { mmProvider: id } });
    setStandaloneId('');
  };

  const addRelay = async (gateway?: SubscriptionGateway) => {
    if ((localTab ? localBusy : busy) || !await autoSave.flush()) return;
    setSaving(true);
    try {
      const id = gateway ? openSubscriptionGateway(gateway) : createCustomRelay();
      await flushPersistentKv();
      setCustomRelayIds(listCustomRelayIds());
      dispatch({ type: 'SET', payload: { mmProvider: id } });
      setStandaloneId(''); setLocalTab(false); setCliTab(false); setAddingProvider(false);
      if (!gateway) toast('已添加供应商，请填写连接信息');
    } catch (error) { toast(error instanceof Error ? error.message : '添加失败'); }
    finally { setSaving(false); }
  };

  const addGroup = async () => {
    if (busy || !await autoSave.flush()) return;
    setSaving(true);
    try {
      const id = createRelayGroup(rootId);
      await flushPersistentKv();
      setCustomRelayIds(listCustomRelayIds());
      dispatch({ type: 'SET', payload: { mmProvider: id } });
      toast('已新增空白密钥分组，请填写密钥并选择该组模型后保存');
    } catch (error) { toast(error instanceof Error ? error.message : '新增密钥分组失败'); }
    finally { setSaving(false); }
  };

  const changeProtocol = (next: ModelProtocol) => {
    if (busy) return;
    const urls = { ...protocolUrls, [protocol]: baseUrl };
    setProtocolUrls(urls);
    let nextUrl = urls[next] || '';
    if (!nextUrl && cur.id === 'qwen' && baseUrl) {
      const normalized = normalizeModelBaseUrl(baseUrl, protocol);
      if (next === 'anthropic' && normalized.endsWith('/compatible-mode/v1')) nextUrl = normalized.replace(/\/compatible-mode\/v1$/, '/apps/anthropic');
      if (next === 'openai' && normalized.endsWith('/apps/anthropic')) nextUrl = normalized.replace(/\/apps\/anthropic$/, '/compatible-mode/v1');
    }
    if(!nextUrl&&cur.id==='gemini'&&baseUrl){
      try{const url=new URL(baseUrl);if(url.origin==='https://generativelanguage.googleapis.com'){
        if(next==='gemini'&&url.pathname.replace(/\/$/,'')==='/v1beta/openai')nextUrl=url.origin+'/v1beta';
        if(next==='openai'&&url.pathname.replace(/\/$/,'')==='/v1beta')nextUrl=url.origin+'/v1beta/openai';
      }}catch{/* 地址输入错误由原校验显示。 */}
    }
    setBaseUrl(nextUrl || baseUrl);
    setProtocol(next);
    setDiscoveredModels([]);
  };

  const deleteRelay = async (confirmedId?: string) => {
    const id = state.mmProvider;
    if (confirmedId && confirmedId !== id) return;
    if (!id.startsWith('oneapi-') || busy || deletingRef.current) return;
    if (listRelayGroupIds(id).length > 1 && !getProviderOverride(id).parentProviderId) return toast('请先删除该中转站内的其它密钥分组');
    if (!confirmedId) { setDeleteTarget(id); return; }
    deletingRef.current = true; setDeleting(true);
    const token = runTokenRef.current;
    const current = () => providerIdRef.current === id && getAppSnapshot().mmProvider === id && runTokenRef.current === token;
    try {
      // 先完成旧稿，再删除；在途写入或子配置校验失败时不得删除或遗留可复活的草稿。
      if (!await autoSave.flush() || !current()) return;
      if (listRelayGroupIds(id).length > 1 && !getProviderOverride(id).parentProviderId) return toast('请先删除该中转站内的其它密钥分组');
      await setApiKey(id, '');
      removeCustomRelay(id);
      await flushPersistentKv();
      if (!current()) return;
      const ids = listCustomRelayIds();
      setCustomRelayIds(ids);
      setRouting(getModelRoutingConfig());
      dispatch({ type: 'SET', payload: { mmProvider: rootId !== id ? rootId : ids[0] || 'oneapi' } });
      toast(state.providerId === id ? '已删除该密钥分组，当前对话请重新选择模型' : '已删除该密钥分组配置');
    } catch (error) { toast(error instanceof Error ? error.message : '删除失败'); }
    finally { deletingRef.current = false; setDeleting(false); setDeleteTarget(''); }
  };

  const discoverModels = () => { if (!busy) { discovery.refresh(); } };

  const runTest = async (kind: 'connection' | 'development') => {
    if (busy || modelTesting || activeProbe.current || probeScopeRef.current !== probeScope) return;
    const controller = new AbortController();
    activeProbe.current = controller;
    const token = ++runTokenRef.current;
    const isActive = () => !controller.signal.aborted && isCurrentRun(token, cur.id) && probeScopeRef.current === probeScope;
    setTesting(true);
    setFailure(null);
    setFailureSource(null);
    try {
      // 只使用用户已确认的快照，避免其他窗口在确认后切换地址或凭据。
      const result = kind === 'connection'
        ? await streamUnsavedConfigurationProbe(modelTestConfig, defaultChatModel, [{ role: 'user', content: 'OK' }],
          [], controller.signal, { maxOutputTokens: 1 })
        : await testUnsavedDevelopmentCapability(modelTestConfig, defaultChatModel, controller.signal);
      if (!isActive()) return;
      markCheck(kind, true, result.evidence);
      toast(kind === 'connection' ? '连接正常' : '已通过原生工具参数测试，尚未验证文件写入和命令执行。');
    } catch (error) {
      if (!isActive()) return;
      markCheck(kind, false);
      setFailure(presentConfigFailure(error, 'test', [keyInput, ...headerRows.map(row => row.value)], modelTestConfig));
      setFailureSource(kind);
    } finally {
      if (activeProbe.current === controller) {
        activeProbe.current = undefined;
        setTesting(false);
      }
    }
  };

  const requestTest = (kind: 'connection' | 'development') => {
    if (!defaultChatModel) return toast('请选择文本模型');
    if (!requestEndpoint || !modelTestConfig.apiKey) return toast('请检查请求地址和 API Key');
    probe.ask({ model: defaultChatModel, kind, send: () => void runTest(kind) });
  };

  // 卡上的唯一入口：retry 真正重做同一种测试，其余动作只把焦点送到对应输入。
  const handleFailureAction = () => {
    if (!failure || failure.action === 'none') return;
    if (failure.action === 'console') { baseUrlRef.current?.focus(); return; }
    if (failure.action === 'key') { keyRef.current?.focus(); return; }
    if (failure.action === 'endpoint') { baseUrlRef.current?.focus(); return; }
    if (failure.action === 'model') {
      setManualModelOpen(true);
      return;
    }
    if (failure.action === 'budget') {
      dispatch({ type: 'SET', payload: { modalModels: false, modalSettings: true, settingsInitialTab: 'usage' } });
      return;
    }
    const source = failureSource;
    if (busy) return;
    if (source === 'catalog') void discoverModels();
    else if (source === 'connection' || source === 'development') requestTest(source);
  };

  const toggleModel = (model: string) => {
    setSelectedModels((current) => {
      const next = current.includes(model)
        ? current.filter((item) => item !== model)
        : [...current, model];
      if (selectedModel === model && !next.includes(model)) setSelectedModel(next.find(item => outputProfile(item).type === 'text') || '');
      if (!selectedModel && next.length) setSelectedModel(next.find(item => outputProfile(item).type === 'text') || '');
      return next;
    });
  };

  const setDefaultModel = (model: string) => {
    setSelectedModels((current) => current.includes(model) ? current : [...current, model]);
    if (outputProfile(model).type === 'text') setSelectedModel(model);
  };

  const updateRouteTarget = (kind: 'architect' | 'executor' | 'cheapModel', value: string) => {
    const [providerId, ...modelParts] = value.split('::');
    const model = modelParts.join('::');
    setRouting(current => ({ ...current, [kind]: providerId && model ? { providerId, model } : undefined }));
  };

  const toggleRouteProvider = (providerId: string) => {
    setRouting(current => ({
      ...current,
      providerOrder: current.providerOrder.includes(providerId)
        ? current.providerOrder.filter(id => id !== providerId)
        : [...current.providerOrder, providerId],
    }));
  };

  const moveRouteProvider = (providerId: string, offset: -1 | 1) => {
    setRouting(current => ({ ...current, providerOrder: moveItem(current.providerOrder, providerId, offset) }));
  };

  const moveRouteModel = (providerId: string, model: string, offset: -1 | 1) => {
    setRouting(current => {
      const fallback = getConfiguredModels(providerById(providerId));
      const order = current.modelOrder[providerId]?.length ? current.modelOrder[providerId] : fallback;
      return { ...current, modelOrder: { ...current.modelOrder, [providerId]: moveItem(order, model, offset) } };
    });
  };

  const saveRouting = () => {
    try {
      if (routing.failoverEnabled && routeProviderIds.length < 2) throw new Error('故障切换至少需要把两个已连接供应商加入队列');
      if (routing.strategy === 'architect-executor' && (!routing.architect || !routing.executor)) throw new Error('多模型路由必须同时选择架构模型和执行模型');
      if (routing.readOnlyEconomyEnabled && !routing.cheapModel) throw new Error('开启只读经济路由前请选择经济模型');
      const saved = saveModelRoutingConfig({
        failoverEnabled: routing.failoverEnabled,
        providerOrder: routeProviderIds,
        modelOrder: Object.fromEntries(connectedProviders.map(provider => [
          provider.id,
          routing.modelOrder[provider.id]?.length ? routing.modelOrder[provider.id] : getConfiguredModels(provider),
        ])),
        strategy: routing.strategy,
        architect: routing.architect,
        executor: routing.executor,
        cheapModel: routing.cheapModel,
        readOnlyEconomyEnabled: routing.readOnlyEconomyEnabled === true,
        readOnlyEconomyUpgradeEnabled: routing.readOnlyEconomyUpgradeEnabled === true,
        advanced: routing.advanced,
      });
      setRouting(saved);
      dispatch({ type: 'SET', payload: { modelSelectionExplicit: false } });
      toast('模型路由策略已保存');
    } catch (error) {
      toast(`保存失败：${error instanceof Error ? error.message : '路由配置无效'}`);
    }
  };

  const save = async () => {
    if (loadingCredential || testing) throw new Error('当前连接检查尚未结束，修改已保留。');
    const savingIdentity = draftIdentity;
    const savingProvider = state.mmProvider;
    setSaving(true);
    try {
      const selected = providerById(state.mmProvider);
      const models = Array.from(new Set(selectedModels.map((item) => item.trim()).filter(Boolean)));
      const model = defaultChatModel;
      const apiKey = keyInput.trim();
      if (!apiKey) throw new Error('API Key 为必填项');
      if (isBailianPlanApiKey(apiKey) && selected.id !== 'qwen') throw new Error('百炼套餐密钥只能配置在“阿里云百炼 · 通义千问”供应商下');
      if (baseInput.error || (selected.type === 'relay' && !baseUrl.trim())) {
        setBaseUrlTouched(true);
        baseUrlRef.current?.focus();
        throw new Error(baseInput.error || '请填写供应商接口地址');
      }
      if (selected.id === 'qwen' && apiKey.toLowerCase().startsWith('sk-ws-') && !baseUrl.trim()) throw new Error('工作空间密钥必须填写控制台提供的专属 Base URL');
      if (!requestEndpoint) throw new Error('地址与协议不匹配。Chat Completions、Anthropic Messages、Responses和Gemini原生的地址与请求格式互不通用');
      if (!models.length || models.includes('自定义模型名称')) throw new Error('请至少选择一个准确的模型名称');
      if (Object.values(modelCapabilities).some(capability => capability.outputType !== undefined && !isModelOutputType(capability.outputType))) {
        throw new Error('模型输出类型无效，请重新选择');
      }
      if (Object.values(modelCapabilities).some(capability => capability.outputTypes !== undefined && !normalizedModelOutputTypes(capability.outputTypes))) {
        throw new Error('模型输出能力必须为非空且受支持的类型列表');
      }
      if (Object.values(modelCapabilities).some(capability => capability.contextTokens !== undefined
        && (!Number.isSafeInteger(capability.contextTokens) || capability.contextTokens <= 0))) throw new Error('模型上下文窗口必须为正整数，或留空跟随目录');
      if (Object.values(modelCapabilities).some(capability =>
        (['maxOutputTokens', 'thinkingBudgetTokens'] as const).some(key => capability[key] !== undefined
          && (!Number.isSafeInteger(capability[key]) || capability[key]! < (key === 'thinkingBudgetTokens' ? 1024 : 1)
            || capability[key]! > 1_000_000)))) {
        throw new Error('模型输出/思考预算必须为有效整数；输出至少1，旧版Claude思考至少1024，且均不超过1000000');
      }
      const headers = headersFromRows(headerRows);
      const invalidHeader = headerRows.find((row) => (row.key.trim() && !row.value.trim()) || (!row.key.trim() && row.value.trim()));
      if (invalidHeader) throw new Error('请求头的键和值必须成对填写');
      const existing = getProviderOverride(state.mmProvider);
      const gateway = existing.subscriptionGateway ? gatewayAddress(baseInput.value, existing.subscriptionGateway) : undefined;
      const savedGroupName = selected.type === 'relay' ? validateKeyGroupName(selected.id, groupName) : undefined;
      const mergedPricing: Record<string, ModelPricing> = {};
      for (const [name, draft] of Object.entries(pricingDrafts)) {
        const pricing = parsePricingDraft(draft);
        if (pricing) mergedPricing[name] = pricing;
      }
      const nextEndpoints = mergeModelGenerationEndpoints({ insecureHttpOrigin, providerId: selected.id, models,
        nativeModels: models.filter(name => outputProfile(name).types.length > 1),
        outputType: name => outputProfile(name).type, baseUrl: baseInput.value || getEffectiveBaseUrl(selected.id),
        drafts: generationDrafts, endpoints: readModelGenerationEndpoints() });
      if (loadedCredential.current.providerId !== savingProvider || loadedCredential.current.key !== apiKey) {
        await setApiKey(savingProvider, apiKey); loadedCredential.current = { providerId: savingProvider, key: apiKey };
      }
      setSelectedCredentialError('');
      const savedDisplayName = existing.parentProviderId
        ? getProviderName(selected.id) + ' · ' + savedGroupName
        : displayName.trim() || selected.name;
      saveProviderOverride(state.mmProvider, {
        displayName: selected.type === 'relay' ? savedDisplayName : undefined,
        nativeOutput,
        ...(gateway ? { localAuth: gateway.local } : {}),
        baseUrl: normalizeModelBaseUrl(gateway?.base ?? baseInput.value, protocol) || undefined,
        protocol,
        insecureHttpOrigin: gateway ? undefined : insecureHttpOrigin || undefined,
        protocolBaseUrls: { ...protocolUrls, [protocol]: normalizeModelBaseUrl(gateway?.base ?? baseInput.value, protocol) },
        groupName: savedGroupName,
        headers,
        flagshipModel: model,
        models,
        modelCapabilities,
        catalogCapabilities,
        pricing: Object.keys(mergedPricing).length ? mergedPricing : undefined,
        balance: balance.trim() ? Number(balance) : undefined,
        budget: lowBalanceLimit.trim() ? Number(lowBalanceLimit) : undefined,
        enabled: true,
      });
      saveGenerationEndpoints(nextEndpoints);
      await flushPersistentKv();
      savedDraftRef.current = { providerId: savingProvider, value: savingIdentity };
      const level = modelCapabilities[state.model]?.reasoningLevel;
      if (state.providerId === savingProvider && level && level !== existing.modelCapabilities?.[state.model]?.reasoningLevel
        && getReasoningCapability({ providerId: savingProvider, model: state.model }).levels.includes(level)) {
        dispatch({ type: 'SET', payload: { power: level } });
      }
      // 保存连接配置不代表切换下一轮模型，也不能静默关闭已保存的多模型分工。
      setConfigured((prev) => ({ ...prev, [state.mmProvider]: true }));
      setConfigRevision(value => value + 1);
      setShowKey(false);
    } catch (e) {
      throw e;
    } finally { setSaving(false); }
  };
  useEffect(() => {
    if (localTab || loadingCredential || testing || !savedDraftRef.current || savedDraftRef.current.providerId !== state.mmProvider
      || savedDraftRef.current.value === draftIdentity && !scheduledDraftRef.current
      || scheduledDraftRef.current === draftIdentity) return;
    // 每次捕获该供应商的完整草稿；等待中的新稿不被旧保存回执重置。
    scheduledDraftRef.current = draftIdentity;
    autoSave.schedule(draftIdentity, save, 'provider:' + state.mmProvider);
  }, [draftIdentity, loadingCredential, localTab, testing, state.mmProvider]);

  const cockpitModels = gatewayKind === 'cockpit' && discovery.state.phase === 'ready'
    ? discoveredModels.filter(model => outputProfile(model).type === 'text' && !selectedModels.includes(model))
    : [];
  const modelOptions = [
    ...(discovery.state.phase === 'ready' ? discoveredModels : []),
    ...manualModels,
    ...selectedModels,
    ...(selectedModel ? [selectedModel] : []),
  ]
    .filter((model, index, all) => model && all.indexOf(model) === index);

  // 只读最近几次真正发生过降级的调用，正常一次成功不写记录，所以这里通常为空。
  const failoverTraces = listFailoverTraces();
  const source = cliTab ? 'cli' : localTab ? 'local' : cur.type === 'official' ? 'official' : 'third-party';
  const fixedGateways = source === 'third-party' ? desktopGatewayPresets.map(preset => ({
    ...preset, connection: relay.find(provider => getProviderOverride(provider.id).subscriptionGateway === preset.id),
  })) : [];
  const sourceProviders = source === 'official' ? official
    : thirdParty.filter(provider => !fixedGateways.some(item => item.connection?.id === provider.id));
  useEffect(() => {
    const list = providerListRef.current, active = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !active) return;
    const top = active.offsetTop - list.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + active.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + active.offsetHeight - list.clientHeight;
  }, [state.mmProvider, source]);
  const changeSource = async (next: typeof source) => {
    if (next === source || localBusy || saving || testing || deletingRef.current) return;
    if (!await autoSave.flush()) return;
    setAddingProvider(false);
    setCliTab(next === 'cli');
    if (next === 'cli') return;
    setEditingModel(null);
    setStandaloneId('');
    if (next === 'local') { setLocalTab(true); return; }
    const candidates = next === 'official' ? official : relay;
    const target = candidates.find(provider => configured[provider.id]) ?? candidates[0];
    if (target) dispatch({ type: 'SET', payload: { mmProvider: target.id } });
    setLocalTab(false);
  };
  const selectProvider = async (id: string, fromPicker = false) => {
    if (localBusy || saving || testing || deletingRef.current || !await autoSave.flush()) return;
    if (id.startsWith('endpoint:')) { setStandaloneId(id.slice('endpoint:'.length)); setLocalTab(false); }
    else {
      setStandaloneId(''); setLocalTab(isLocalModelProvider(id));
      dispatch({ type: 'SET', payload: { mmProvider: id } });
    }
    if (fromPicker) setAddingProvider(false);
  };
  const modelTabs = <SegmentedControl label="模型运行位置" className="mm-source-tabs" value={source}
    disabled={localBusy || saving || testing || deleting} onChange={key => void changeSource(key)}
    options={([['official', '官方渠道', Cloud], ['third-party', '第三方供应商', Network], ['local', '本地直连', HardDrive], ['cli', '原生订阅 / CLI', Cloud]] as const)
      .map(([value, label, Icon]) => ({ value, label: <><Icon size={16} strokeWidth={1.5} />{label}</> }))} />;

  if (retiredGateway) return null;
  return (
    <PromptEnhancementSettingsBoundary onBeforeLeave={guard => autoSave.register('enhancement', guard)}>
    <section className="settings-models" aria-label="模型配置">
        <div className="mm-connection-toolbar">
          {modelTabs}
          {!quickConnect && <button type="button" className="btn ghost" onClick={() => setEnhancementOpen(true)}><I name="i-gear" size={14} />提示词增强</button>}
          {source === 'third-party' && <button type="button" className="btn ghost mm-add-provider" disabled={localBusy || saving || testing || deleting}
            onClick={() => setAddingProvider(true)}><Plus size={14} />添加供应商</button>
          }
          {!cliTab && <AutoSaveIndicator status={autoSave.status} error={autoSave.error} />}
        </div>
        {cliTab ? <ExternalAgentSettings key={state.workspacePath || state.draftWorkspacePath} workspacePath={state.workspacePath || state.draftWorkspacePath}
          sessionId={state.sessionId || undefined}
          onBeforeLeave={guard => autoSave.register('cli', guard)} /> : <div className="mm-workspace">
          <nav ref={providerListRef} className="mm-provider-list" aria-label="模型供应商列表">
            {fixedGateways.map(({ id, name, connection }) => {
              const selected = !standalone && connection?.id === cur.id;
              const health = connection && getEndpointHealth(connection.id);
              const ready = Boolean(connection && configured[connection.id]);
              const status = health?.consecutiveFailures ? 'warning' : ready && health?.samples.length ? 'connected' : 'unverified';
              const label = status === 'warning' ? '最近请求失败' : status === 'connected' ? '最近连接成功' : ready ? '已配置，尚未验证连接' : '未配置';
              return <button key={'gateway-' + id} type="button" disabled={busy} aria-label={name}
                aria-current={selected ? 'page' : undefined}
                onClick={() => connection ? void selectProvider(connection.id) : void addRelay(id)}>
                <ProviderMark provider={connection ?? providerById('oneapi')} name={name} />
                <span title={name}>{name}</span>
                <i className="mm-provider-dot" data-status={status} role="img" aria-label={label} title={label} />
              </button>;
            })}
            {uniqueModelProviders(source === 'local' ? LOCAL_MODEL_SERVICES.map(service => providerById(service.id)) : sourceProviders).map(provider => {
              const selected = !standalone && (source === 'local'
                ? (isLocalModelProvider(state.mmProvider) ? state.mmProvider : LOCAL_MODEL_SERVICES[0].id) === provider.id : cur.id === provider.id);
              const health = getEndpointHealth(provider.id);
              const ready = source === 'local' ? Boolean(getProviderOverride(provider.id).models?.length) : configured[provider.id];
              const status = health.consecutiveFailures > 0 ? 'warning' : ready && health.samples.length > 0 ? 'connected' : 'unverified';
              const statusLabel = health.consecutiveFailures > 0 ? '最近请求失败' : status === 'connected' ? '最近连接成功'
                : ready ? '已配置，尚未验证连接' : credentialScanError ? '配置状态读取失败' : '未配置';
              return <button key={provider.id} type="button" aria-current={selected ? 'page' : undefined}
                disabled={source === 'local' ? localBusy : busy} onClick={() => void selectProvider(provider.id)}>
                <ProviderMark provider={provider} name={getProviderName(provider.id)} />
                <span title={getProviderConnectionName(provider.id)}>{getProviderConnectionName(provider.id)}</span>
                <i className="mm-provider-dot" data-status={status} role="img" aria-label={statusLabel} title={statusLabel} />
              </button>;
            })}
            {source === 'third-party' && standaloneEndpoints.map(endpoint => <button key={endpoint.id} type="button"
              aria-current={standaloneId === endpoint.id ? 'page' : undefined} disabled={busy} onClick={() => void selectProvider('endpoint:' + endpoint.id)}>
              <span className="mm-provider-avatar">{endpoint.label.slice(0, 1)}</span><span>{endpoint.label}</span><small>专用</small>
            </button>)}
          </nav>
          <div className="mm-provider-content">
        {localTab ? <LocalModelSettings embedded onBusy={setLocalBusy} onBeforeLeave={guard => autoSave.register('local', guard)} /> : <>
        {credentialScanError && <div className="mm-credential-error" role="alert">凭据状态读取失败</div>}
        {standalone ? <StandaloneModelSettings key={standalone.id} endpoint={standalone}
          onBeforeLeave={guard => autoSave.register('standalone', guard)} /> : <div className="modal-models">
          <div className="mm-detail">
            <header className="mm-detail-heading"><ProviderMark provider={cur} name={getProviderName(cur.id)} />
              <div><h3>{getProviderConnectionName(cur.id)}</h3><small>{gatewayKind ? '订阅网关 · 主对话' : cur.type === 'official' ? '官方渠道' : '第三方供应商'}</small></div>
              {cur.id.startsWith('oneapi-') && <ActionButton aria-label={rootId === cur.id ? (gatewayKind ? '清除网关配置' : '删除供应商') : '删除密钥分组'}
                disabled={busy} onClick={() => void deleteRelay()}><Trash2 size={16} /></ActionButton>}
            </header>
            {rootId !== cur.id && <p className="mm-current-group">密钥分组 · {groupName}</p>}


            {selectedCredentialError && <div className="mm-credential-error detail" role="alert"><strong>无法读取系统凭据</strong><span>{selectedCredentialError}</span><small>这不是“未配置 API Key”。请检查 Windows 凭据管理器服务后重试。</small></div>}

            <FieldSet className="mm-connection-fields" disabled={busy}>
            <FieldSet className="mm-setup-section mm-connection-section" aria-labelledby="mm-connect-heading">
            <FieldLegend className="mm-step-heading" id="mm-connect-heading">连接信息</FieldLegend>
            {gatewayKind && <p className="hint">订阅权益和用量由网关上游决定。仅使用获授权的网关地址和密钥，勿填写账号密码或 Cookie。</p>}
            <FieldGroup>

            {quickConnect && cur.type === 'official' && !baseUrl && !customAddress && !workspaceKey
              ? <button type="button" className="btn ghost" onClick={() => setCustomAddress(true)}>使用官方地址 · 自定义地址…</button>
              : <Field className="mm-form-field relay-required">
              <FieldLabel htmlFor="model-base-url">{cur.type === 'relay' ? 'Base URL（必填）' : 'Base URL'}</FieldLabel>
              <Input id="model-base-url" ref={baseUrlRef} type="text" inputMode="url" data-help="直接粘贴供应商控制台提供的接口 URL 即可；系统会按协议规范化并预览请求地址。本机网关支持 localhost 或 127.0.0.1；官方直连可留空使用默认。更改自动保存。" value={baseUrl} aria-invalid={baseUrlTouched && Boolean(baseInput.error || (cur.type === 'relay' && !baseUrl.trim()))} aria-describedby="model-base-url-feedback" onBlur={() => {
                setBaseUrlTouched(true);
                if (!baseInput.error) { setBaseUrl(normalizeModelBaseUrl(baseInput.value, protocol)); }
              }} readOnly={Boolean(getProviderOverride(cur.id).parentProviderId)} onChange={event => setBaseUrl(event.target.value)} placeholder={gatewayKind === 'cockpit' ? 'Cockpit Tools API 服务地址' : cur.id === 'qwen' ? '粘贴控制台复制的接口 URL' : cur.base || '粘贴供应商提供的接口 URL'} />
              {rootId !== cur.id && <div className="hint">地址和协议由供应商统一管理。
                <button type="button" className="btn" disabled={busy} onClick={() => pick(rootId)}>编辑中转站</button>
              </div>}
              <div id="model-base-url-feedback" className={baseUrlTouched && baseInput.error ? 'mm-field-error' : 'hint'}
                role={baseUrlTouched && baseInput.error ? 'alert' : undefined}>
                {baseUrlTouched && baseInput.error ? baseInput.error : baseUrlTouched && cur.type === 'relay' && !baseUrl.trim()
                  ? '请填写供应商接口地址' : ''}
              </div>
            </Field>}

            {!quickConnect && protocol !== 'anthropic' && <label className="mm-native-output" title="没有明确上限且协议允许时，由供应商决定输出长度。关闭后使用平台估算值。">
              <input type="checkbox" checked={nativeOutput} onChange={event => setNativeOutput(event.target.checked)} />
              回复长度跟随模型
            </label>}
            {httpOrigin && <label className="mm-http-consent"><input type="checkbox" checked={insecureHttpOrigin === httpOrigin}
              disabled={Boolean(getProviderOverride(cur.id).parentProviderId)}
              onChange={event => setInsecureHttpOrigin(event.target.checked ? httpOrigin : '')} />
              允许 HTTP 明文连接（密钥未加密）</label>}
            <Field className="mm-form-field">
              <Tooltip label="API Key" description={gatewayKind ? '使用网关签发的 API Key，密钥将随请求发送给所填网关。' : `使用 ${cur.name} 控制台创建的密钥，保存在本机安全存储。`} placement="right">
                <FieldLabel htmlFor="model-api-key">{gatewayKind ? '网关 API Key（必填）' : 'API Key（必填）'}</FieldLabel>
              </Tooltip>
              <InputGroup className="mm-key-input">
                <InputGroupInput
                  id="model-api-key"
                  ref={keyRef}
                  aria-label="API Key"
                  data-help="填写当前供应商或密钥分组的 API Key，停止输入后自动写入本机安全存储。连接测试仍需手动发起。"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={keyInput}
                  placeholder={gatewayKind ? '填入网关 API Key' : cur.type === 'official' ? 'sk-...' : '填入中转站 Key'}
                  onChange={(e) => setKeyInput(e.target.value)}
                />
                <InputGroupAddon><Tooltip label={showKey ? '隐藏密钥' : '显示密钥'} description="仅切换当前输入框显示，关闭窗口或切换分组后恢复隐藏。" placement="top"><button type="button" className="icon-btn" aria-label={showKey ? '隐藏密钥' : '显示密钥'} aria-pressed={showKey} onClick={() => setShowKey(value => !value)}><I name="i-eye" size={16} /></button></Tooltip></InputGroupAddon>
              </InputGroup>
              <div className="hint mm-key-hint">密钥仅保存在本机安全存储。
                {cur.consoleUrl && <a href={cur.consoleUrl} target="_blank" rel="noopener noreferrer">获取密钥</a>}
              </div>
              {isBailianPlanApiKey(keyInput) && <div className="mm-key-notice" role="note">
                百炼密钥与 Base URL 必须配套；优先使用填写的地址。旧版 {getBailianPlanKind(keyInput) === 'coding' ? 'Coding Plan' : 'Token Plan'} 默认地址：{getBailianPlanBaseUrl(keyInput)}。请以控制台为准。
              </div>}
            </Field>
            <SettingsDisclosure defaultOpen={initialFocus.field === 'name'} className="mm-connection-options" label={<>连接选项 · {protocol === 'anthropic' ? 'Anthropic Messages' : protocol === 'responses' ? 'Responses' : protocol==='gemini'?'Gemini 原生':'Chat Completions'}</>}>
            {cur.type === 'relay' && rootId === cur.id && <Field className="mm-form-field">
              <FieldLabel htmlFor="provider-display-name">中转站名称</FieldLabel>
              <Input id="provider-display-name" ref={nameRef} type="text" value={displayName}
                data-dialog-initial={(initialFocus.providerId === cur.id && initialFocus.field === 'name') || undefined}
                onChange={event => setDisplayName(event.target.value)} placeholder={cur.name} />
            </Field>}
            <div className="field" >
              <label htmlFor="model-protocol">模型连接协议</label>
              <BoundedSelect id="model-protocol" data-help="按供应商文档选择接口协议；各协议地址和请求格式互不通用。Gemini原生使用/v1beta基础地址；密钥子分组沿用默认分组协议。" value={protocol} disabled={busy || Boolean(getProviderOverride(cur.id).parentProviderId)} onChange={event => changeProtocol(event.target.value as ModelProtocol)}>
                <option value="openai">OpenAI Chat Completions</option>
                <option value="anthropic">Anthropic Messages</option>
                <option value="responses">OpenAI Responses（/v1/responses）</option>
                <option value="gemini">Gemini 原生（:streamGenerateContent）</option>
              </BoundedSelect>
              <div className="hint"><TipText label="接口协议说明" description="四种协议互不通用。Gemini原生使用contents和x-goog-api-key，保留函数调用与思考签名；原有兼容协议连接需要手动选择才会切换。">协议说明</TipText></div>
            </div>

              <output className="mm-endpoint" aria-label="实际请求地址">POST {requestEndpoint || '请填写与协议匹配的地址'}</output>
            </SettingsDisclosure>
            </FieldGroup>
            </FieldSet>
            <FieldSet className="mm-setup-section mm-model-section" aria-labelledby="mm-select-heading">
            <FieldLegend className="mm-step-heading" id="mm-select-heading">模型目录与选择</FieldLegend>
            <FieldGroup>
            <div className="mm-catalog-status">
              <button type="button" className="btn ghost" disabled={busy} aria-haspopup="dialog" onClick={() => setManualModelOpen(true)}><Plus size={13} />添加模型</button>
              {cockpitModels.length > 0 && <button type="button" className="btn ghost" disabled={busy}
                onClick={() => {
                  setSelectedModels(current => [...new Set([...current, ...cockpitModels])]);
                  if (!defaultChatModel) setSelectedModel(cockpitModels[0]);
                }}><Plus size={13} />启用全部对话模型（{cockpitModels.length}）</button>}
              <span role="status" aria-live="polite" data-phase={discovery.state.phase}>
                {discovery.state.message}
              </span>
              <Tooltip label="刷新模型列表" description="仅获取供应商模型目录，不执行生成、不保存配置；连接测试仍需手动点击。">
                <button className="btn" type="button" onClick={discoverModels} disabled={busy || discovering || !catalogPreparation.ready}>
                  <I name="i-refresh" size={13} />{discovering ? '获取中…' : discovery.state.phase === 'error' ? '重试获取' : '刷新列表'}
                </button>
              </Tooltip>
            </div>

            {failure && <div ref={failureRef} style={{ marginTop: 10 }}>
              <ConfigFailureNotice failure={failure} onAction={handleFailureAction} disabled={busy} />
            </div>}

            <div className="mm-model-manager">
            <FieldGroup>
            <Field>
              <input id="model-search" className="mm-model-search" type="search" aria-label="搜索模型" placeholder="搜索模型" value={modelSearch}
                onChange={event => setModelSearch(event.target.value)} />
              <ModelConnectionTests config={modelTestConfig}
                scope={JSON.stringify([probeScope, selectedModels.map(model => [model, outputProfile(model).types])])}
                onTestingChange={setModelTesting}>
              <div className="mm-model-selection" role="group" aria-label="模型列表">
                <div className="mm-model-selection-head">
                  <span>已选 {selectedModels.length} 个</span>
                  <span>默认：{defaultChatModel || '未选择'}</span>
                </div>
                {modelOptions.filter(model => model.toLowerCase().includes(modelSearch.trim().toLowerCase())).map((model) => {
                  const selected = selectedModels.includes(model);
                  const profile = outputProfile(model);
                  return (
                    <ModelSettingsRow key={model} model={model} selected={selected} isDefault={selected && profile.type === 'text' && model === defaultChatModel}
                      capabilities={modelCapabilityPresentation(model, modelCapabilities[model], catalogCapabilities[model], profile)} types={profile.types}
                      testDisabled={busy || !keyInput.trim() || !requestEndpoint} onToggle={() => toggleModel(model)} onDefault={() => setDefaultModel(model)}
                      onEdit={() => setEditingModel({ providerId: cur.id, model })}
                      editing={editingModel?.providerId === cur.id && editingModel.model === model}
                      onRemove={() => toggleModel(model)} />
                  );
                })}
              </div>
              </ModelConnectionTests>
              <div className="hint mm-model-test-hint"><TipText label="连接测试说明" description="按当前填写的配置逐个测试，可能产生少量模型用量；仅验证连接，不代表编程或生成能力。修改配置后测试结果会清除。">连接测试可能产生少量用量</TipText></div>
            </Field>
            </FieldGroup>
            </div>

            </FieldGroup>
            </FieldSet>
            {!quickConnect && <SettingsDisclosure className="mm-global-advanced" label="全局高级设置" icon="i-sliders">
              <p className="hint">请求头和账户信息仅用于当前供应商；路由策略对所有连接生效。</p>
              <div className="mm-advanced" id="mm-advanced-content">
                {cur.type === 'relay' && <SettingsDisclosure label="供应商与多密钥" icon="i-key">
                  <ProviderKeyGroupSettings providerId={cur.id} groupName={groupName} disabled={busy}
                    onNameChange={setGroupName} onSelect={pick} onAdd={() => void addGroup()} onDelete={() => void deleteRelay()} />
                </SettingsDisclosure>}
                <SettingsDisclosure label="自定义请求头" icon="i-sliders">
                <div className="field">
                  <Tooltip label="自定义请求头" description="所有官方厂商和中转站都支持按键值对添加请求头。请求时会与鉴权头一起发送。" placement="right">
                    <label>自定义请求头（键值对）</label>
                  </Tooltip>
                  <div className="header-kv-list">
                    {headerRows.map((row, index) => (
                      <div className="header-kv-row" key={index}>
                        <input data-help="填写 HTTP 请求头名称，与右侧值成对填写；留空行忽略，点击保存后随该供应商请求发送。拉取模型目录会使用当前草稿。" value={row.key} onChange={(event) => setHeaderRows((rows) => rows.map((item, i) => i === index ? { ...item, key: event.target.value } : item))} placeholder="Header 名称" aria-label={`请求头 ${index + 1} 名称`} />
                        <input data-help="填写与左侧请求头名称配套的文本值；按供应商要求保留必要前缀，点击保存后用于请求。拉取模型目录会使用当前草稿。" value={row.value} onChange={(event) => setHeaderRows((rows) => rows.map((item, i) => i === index ? { ...item, value: event.target.value } : item))} placeholder="Header 值" aria-label={`请求头 ${index + 1} 值`} />
                        <Tooltip label="删除请求头" description="移除这一行请求头配置。" placement="left">
                          <button type="button" className="icon-btn" aria-label={`删除请求头 ${index + 1}`} disabled={headerRows.length === 1 && !row.key && !row.value} onClick={() => setHeaderRows((rows) => rows.filter((_, i) => i !== index))}><I name="i-x" size={12} /></button>
                        </Tooltip>
                      </div>
                    ))}
                    <Tooltip label="添加请求头" description="新增一组 Header 名称和值。" placement="top">
                      <button type="button" className="btn header-add" onClick={() => setHeaderRows((rows) => [...rows, { key: '', value: '' }])}>+ 添加请求头</button>
                    </Tooltip>
                  </div>
                </div>
                </SettingsDisclosure>
                <SettingsDisclosure label="计费与倍率" icon="i-chart">
                <ModelPricingSettings key={state.mmProvider} providerId={cur.id} models={selectedModels} defaultModel={selectedModel} autoSave
                  outputType={name => outputProfile(name).type} value={pricingDrafts} onChange={setPricingDrafts} />
                <div className="field-inline">
                  <div className="field">
                    <Tooltip label="账户余额" description="手动填写平台上的当前余额。每次任务结束后按实际用量在本地扣减，用于估算，不会去平台改动任何数据。" placement="top">
                      <label>账户余额（¥）</label>
                    </Tooltip>
                    <input inputMode="decimal" data-help="以人民币数值手动记录该供应商账户余额，点击保存后用于本地用量估算；留空不设置，不会同步或修改供应商账户余额。" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="可选，本地估算" />
                  </div>
                  <div className="field">
                    <Tooltip label="余额提醒阈值" description="估算余额低于该值时会提示余额不足，提醒你去平台充值。" placement="top">
                      <label>余额提醒阈值（¥）</label>
                    </Tooltip>
                    <input inputMode="decimal" data-help="填写人民币数值作为本地估算余额的提醒阈值，点击自动保存后生效；留空不设置提醒阈值。" value={lowBalanceLimit} onChange={(e) => setLowBalanceLimit(e.target.value)} placeholder="例如 10" />
                  </div>
                </div>
                </SettingsDisclosure>
                <SettingsDisclosure label="失败计数" icon="i-history">
                <div className="field">
                  <Tooltip label="连接健康状态" description="记录该供应商连续请求失败的次数。只有明确启用故障切换并保存候选队列后，才会向授权的其他供应商发送任务上下文；此计数不是固定切换阈值。" placement="right">
                    <label>连接健康状态</label>
                  </Tooltip>
                  <div className="hint">累计连续失败 {failureCounts[state.mmProvider] ?? 0} 次</div>
                  <Tooltip label="重置失败计数" description="清零该供应商的连续失败次数，便于重新开始诊断。" placement="top">
                    <button
                      className="btn"
                      type="button"
                      style={{ marginTop: 8 }}
                      onClick={() => { resetProviderFailure(state.mmProvider); setFailureCounts((prev) => ({ ...prev, [state.mmProvider]: 0 })); toast('已重置失败计数'); }}
                    >重置失败计数</button>
                  </Tooltip>
                </div>
                </SettingsDisclosure>
              </div>

            <SettingsDisclosure className="mm-diagnostics" label="连接诊断与自动路由">
            <div className="mm-health" aria-label="接入点健康状态">
              <span>{getEndpointHealth(cur.id).status}</span>
              <span>P50 {Math.round(getEndpointHealth(cur.id).latencyP50)} ms</span>
              <span>额度 {getProviderOverride(cur.id).balance ?? '未设置'}</span>
              <Tooltip label="测试连接"><button type="button" className="icon-btn" aria-label="测试连接" disabled={testDisabled} onClick={() => requestTest('connection')}><I name="i-refresh" size={14} /></button></Tooltip>
            </div>
            <div className="hint" aria-label="当前模型验证记录" aria-live="polite" style={{ overflowWrap: 'anywhere' }}>
              <div>{gatewayKind ? '网关别名' : '请求模型'}　{defaultChatModel || '未选择'} · {protocol} · 上游身份未独立验证</div>
              <div>目录　{discovery.state.phase === 'ready' ? (discoveredModels.includes(defaultChatModel) ? '已列出' : '未列出') : discovery.state.message}
                {discovery.checkedAt > 0 && ' · ' + new Date(discovery.checkedAt).toLocaleTimeString()}</div>
              <div>连接　{checks.connection?.label || '未测试'}　工具参数　{checks.development?.label || '未测试'}</div>
              {checks.connection?.evidence && <div>连接回执　{probeEvidenceText(checks.connection.evidence)}</div>}
              {checks.development?.evidence && <div>工具回执　{probeEvidenceText(checks.development.evidence)}</div>}
              <div>余额未查询 · 账单未核对</div>
              <div>{gatewayKind ? '订阅网关 · 计费以网关与上游订阅为准' : '自带 API Key · 计费以接入服务商为准'}</div>
            </div>
            <Tooltip label="测试编程工具" description="检查当前模型能否返回正确的工具参数，会产生少量模型用量，不修改文件。"><button type="button" aria-label="测试编程工具" className="btn" disabled={testDisabled} onClick={() => requestTest('development')}>测试编程工具</button></Tooltip>
            <ProviderHealthOverview providers={allProviders} configured={configured} />
            <GenerationHealthOverview providerId={cur.id} />
            <section className="mm-routing-card" aria-label="模型自动路由配置">
              <Tooltip label={showRouting ? '收起模型路由' : '配置模型路由'} description="设置供应商与模型故障切换队列，以及旗舰模型规划、经济模型执行的自动分工。" placement="top">
                <button type="button" className="mm-routing-head" onClick={() => setShowRouting(value => !value)} aria-expanded={showRouting}>
                  <span><I name={showRouting ? 'i-chev-d' : 'i-chev-r'} size={11} /> 自动路由与故障切换</span>
                  <small>{routing.strategy === 'architect-executor' ? '旗舰规划 · 经济执行' : routing.failoverEnabled ? `${routeProviderIds.length} 个供应商候补` : '未开启'}</small>
                </button>
              </Tooltip>
              {showRouting && <div className="mm-routing-body">
                <div className="mm-route-setting">
                  <div><SettingTip label="供应商故障切换" description="额度、鉴权与网关错误会跳过该供应商的全部模型；限流与流中断先在同一供应商内按模型优先级降级，短时限流重试后再换站。"><strong>供应商故障切换</strong></SettingTip><p>已开始输出或用户取消时不自动重放。</p></div>
                  <Tooltip label={routing.failoverEnabled ? '关闭故障切换' : '开启故障切换'} description="允许按已保存队列处理限流、凭据失效、额度耗尽和重试失败。" placement="left"><Switch  aria-label="开启供应商故障切换" checked={routing.failoverEnabled} onCheckedChange={() => setRouting(current => ({ ...current, failoverEnabled: !current.failoverEnabled }))} /></Tooltip>
                </div>
                <div className="mm-route-label">供应商 / 密钥分组队列（仅勾选的连接参与切换）</div>
                {connectedProviders.length === 0 && <div className="hint">请先保存至少一个供应商的 API Key 与模型配置。</div>}
                <div className="mm-route-list">
                  {connectedProviders
                    .slice()
                    .sort((a, b) => {
                      const ai = routeProviderIds.indexOf(a.id);
                      const bi = routeProviderIds.indexOf(b.id);
                      return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
                    })
                    .map(provider => {
                      const included = routeProviderIds.includes(provider.id);
                      const modelQueue = routing.modelOrder[provider.id]?.length ? routing.modelOrder[provider.id] : getConfiguredModels(provider);
                      const position = routeProviderIds.indexOf(provider.id);
                      return <div className={`mm-route-provider ${included ? 'active' : ''}`} key={provider.id}>
                        <div className="mm-route-provider-head">
                          <label><input type="checkbox" checked={included} onChange={() => toggleRouteProvider(provider.id)} /> <ProviderMark provider={provider} name={getProviderName(provider.id)} /> {getProviderConnectionName(provider.id)}</label>
                          {included && <div className="mm-order-actions">
                            <Tooltip label="上移供应商" description="提高该供应商在故障切换队列中的优先级。" placement="top"><button type="button" className="icon-btn" disabled={position <= 0} onClick={() => moveRouteProvider(provider.id, -1)}>↑</button></Tooltip>
                            <Tooltip label="下移供应商" description="降低该供应商在故障切换队列中的优先级。" placement="top"><button type="button" className="icon-btn" disabled={position < 0 || position >= routeProviderIds.length - 1} onClick={() => moveRouteProvider(provider.id, 1)}>↓</button></Tooltip>
                          </div>}
                        </div>
                        {included && <div className="mm-route-models">
                          {modelQueue.map((model, index) => {
                            const cooling = getModelHealth(provider.id, model).status === 'open';
                            return <div key={model} className={cooling ? 'cooling' : ''}>
                              <span>{index + 1}. {model}{cooling ? '（冷却中）' : ''}</span>
                              <span className="mm-order-actions"><Tooltip label="上移模型" description="提高该模型在当前供应商中的候选优先级。" placement="top"><button type="button" aria-label={`上移模型 ${model}`} disabled={index === 0} onClick={() => moveRouteModel(provider.id, model, -1)}>↑</button></Tooltip><Tooltip label="下移模型" description="降低该模型在当前供应商中的候选优先级。" placement="top"><button type="button" aria-label={`下移模型 ${model}`} disabled={index === modelQueue.length - 1} onClick={() => moveRouteModel(provider.id, model, 1)}>↓</button></Tooltip></span>
                            </div>;
                          })}
                        </div>}
                      </div>;
                    })}
                </div>
                <div className="mm-route-label">任务分工</div>
                <div className="field">
                  <BoundedSelect aria-label="模型路由模式" value={routing.strategy} onChange={event => setRouting(current => ({ ...current, strategy: event.target.value === 'architect-executor' ? 'architect-executor' : 'standard' }))}>
                    <option value="standard">单模型执行</option>
                    <option value="architect-executor">多模型自动路由：旗舰规划，经济执行</option>
                  </BoundedSelect>
                </div>
                <div className="field"><label htmlFor="cheap-model-route">经济子模型（资料搜索、摘要与文档整理）</label><BoundedSelect id="cheap-model-route" value={targetValue(routing.cheapModel)} onChange={event => updateRouteTarget('cheapModel', event.target.value)}><option value="">未配置，沿用主模型</option>{routeTargets.map(target => <option key={`cheap-${targetValue(target)}`} value={targetValue(target)}>{routeTargetName(target)}</option>)}</BoundedSelect></div>
                <div className="hint">主模型选定不锁定已配置的经济子模型。轻量子任务使用子模型自身默认思考；复杂实现与审查沿用主模型，独立档位配置优先。Ollama主任务仅派发本地子模型。卡片显示实际模型；未配置或未实测时不宣称更省钱、更快。</div>
                <div className="set-row">
                  <div className="grow"><SettingTip label="只读任务经济路由" description="默认关闭。单模型模式下，明确只读工具范围的运行可使用上方经济模型；手动选模、计划和写任务沿用原模型。须明确配置工具和上下文能力，能力不明时不切换。"><div className="lbl">只读任务经济路由</div></SettingTip></div>
                  <Tooltip label="只读任务经济路由" description="明确只读运行可用已配置经济模型；手动锁定、计划、写任务或能力不明确时沿用原模型。" placement="left">
                    <Switch aria-label="只读任务经济路由" checked={routing.readOnlyEconomyEnabled === true}
                       onCheckedChange={() => setRouting(current => ({ ...current, readOnlyEconomyEnabled: !current.readOnlyEconomyEnabled }))} />
                  </Tooltip>
                </div>
                <div className="hint">开启表示同意明确只读运行的任务内容发送到上方已配置的经济模型（可能是另一供应商）。只按工具范围与声明能力选择，未比较价格、不保证费用下降；不会自动重放工具任务。</div>
                <div className="set-row">
                  <div className="grow"><SettingTip label="经济模型失败后同站升级" description="默认关闭。经济模型与原选模型须同属一个供应商；未输出时遇模型不存在或明确短期限流，当前请求可改用原模型一次。每次请求最多尝试两个模型，已有工具不重做。"><div className="lbl">经济模型失败后同站升级</div></SettingTip></div>
                  <Tooltip label="经济模型失败后同站升级" description="仅重试未输出的当前模型请求；网络、凭据、额度、部分输出、取消和能力不满足均不触发升级。" placement="left">
                    <Switch aria-label="经济模型失败后同站升级" checked={routing.readOnlyEconomyUpgradeEnabled === true}
                       onCheckedChange={() => setRouting(current => ({ ...current, readOnlyEconomyUpgradeEnabled: !current.readOnlyEconomyUpgradeEnabled }))} />
                  </Tooltip>
                </div>
                <div className="hint">须先开启只读经济路由。升级启用且目标符合条件时，本次经济请求仅尝试经济与同站原模型，不继续故障切换队列；仍受请求、目标、时间和费用预算限制。升级可能增加费用，不保证模型更强。关闭或跨供应商目标时沿用原故障切换设置。</div>
                {routing.strategy === 'architect-executor' && <div className="field-inline mm-route-phases">
                  <div className="field"><label>架构与设计模型</label><BoundedSelect value={targetValue(routing.architect)} onChange={event => updateRouteTarget('architect', event.target.value)}><option value="">请选择旗舰模型</option>{routeTargets.map(target => <option key={`a-${targetValue(target)}`} value={targetValue(target)}>{routeTargetName(target)}</option>)}</BoundedSelect></div>
                  <div className="field"><label>编码与验证模型</label><BoundedSelect value={targetValue(routing.executor)} onChange={event => updateRouteTarget('executor', event.target.value)}><option value="">请选择经济模型</option>{routeTargets.map(target => <option key={`e-${targetValue(target)}`} value={targetValue(target)}>{routeTargetName(target)}</option>)}</BoundedSelect></div>
                </div>}
                {failoverTraces.length > 0 && <div className="mm-route-trace" aria-label="最近的供应商降级记录">
                  <div className="mm-route-label">最近的降级记录（最多 50 条）</div>
                  {failoverTraces.map(record => <div key={record.at}>
                    <span className="mm-route-trace-time">{new Date(record.at).toLocaleString('zh-CN')}</span>
                    <span>{record.summary}</span>
                  </div>)}
                  <div className="hint">只记录真正发生过降级选择的调用；全部失败时不会标记为「已切换」。</div>
                </div>}
                <div className="mm-route-consent">只有明确开启故障切换并勾选队列后，才允许切换到另一供应商或密钥分组，可能采用不同倍率。未开启时不会自动换密钥；出现部分流式输出后不会自动重放。</div>
                <AdvancedFailoverSettings value={routing.advanced} onChange={advanced => setRouting(current => ({ ...current, advanced }))} />
                <Tooltip label="保存路由策略" description="保存故障切换授权、队列顺序和多模型阶段分工。" placement="top"><button type="button" className="btn primary" onClick={saveRouting}>保存路由策略</button></Tooltip>
              </div>}
            </section>
            </SettingsDisclosure>
            </SettingsDisclosure>}
            </FieldSet>
            <div className="mm-actions">
              {autoSave.status === 'error' && <Button variant="ghost" className="btn" onClick={() => void autoSave.retry()}>重试保存</Button>}
              {!quickConnect && <Button variant="ghost" className="btn" onClick={() => void close()}>完成</Button>}
            </div>
          </div>
        </div>}
        {probe.dialog}
        {manualModelOpen && <AddModelDialog existing={modelOptions} protocol={protocol} onClose={() => setManualModelOpen(false)}
          onSave={(model, capabilities) => {
            setManualModels(items => [...items, model]); setSelectedModels(items => [...items, model]);
            setModelCapabilities(current => ({ ...current, [model]: capabilities }));
            if ((capabilities.outputType || outputProfile(model).type) === 'text') setSelectedModel(model);
            setManualModelOpen(false); toast('模型已加入，配置正在自动保存');
          }} />}
        {editingModel?.providerId === cur.id && <ModelSettingsDrawer key={`${cur.id}:${editingModel.model}`}
          providerId={cur.id} providerName={getProviderConnectionName(cur.id)} model={editingModel.model} protocol={protocol}
          baseUrl={baseInput.value || getEffectiveBaseUrl(cur.id)} insecureHttpOrigin={insecureHttpOrigin}
          capabilities={modelCapabilities} catalog={catalogCapabilities} endpoints={generationEndpoints} generation={generationDrafts}
          onCapabilitiesChange={setModelCapabilities} onGenerationChange={setGenerationDrafts}
          status={<><AutoSaveIndicator status={autoSave.status} error={autoSave.error} />
            {autoSave.status === 'error' && <button type="button" className="btn ghost" onClick={() => void autoSave.retry()}>重试保存</button>}</>}
          disabled={loadingCredential || testing || deleting} reasoningRef={reasoningRef} focusReasoning={focusReasoning}
          onBeforeLeave={guard => autoSave.register('drawer', guard)}
          onClose={() => { void autoSave.flush().then(saved => { if (saved) setEditingModel(null); }); }} />}

        </>}
          </div>
        </div>}
        <SettingsDrawer open={enhancementOpen} title="提示词增强" description="按需配置提示词润色与独立模型。" closeLabel="关闭提示词增强" onClose={() => { void autoSave.flush().then(saved => { if (saved) setEnhancementOpen(false); }); }}>
          <PromptEnhancementSettingsCard providers={connectedProviders.map(provider => ({ id: provider.id,
          name: getProviderConnectionName(provider.id), models: getConfiguredModels(provider).map(id => ({ id })) }))} />
        </SettingsDrawer>
        {source === 'third-party' && addingProvider && <ModelFormDialog title="添加供应商" description="选择官方渠道、本地服务，或添加独立的第三方连接。"
          busy={saving} onClose={() => setAddingProvider(false)}>
          <div className="mm-provider-picker">
            <button className="btn" type="button" disabled={saving || localBusy || testing} onClick={() => void addRelay()}><Plus size={16} />自定义供应商</button>
            <h3>官方渠道</h3>
            {official.map(provider => <button key={provider.id} type="button" onClick={() => void selectProvider(provider.id, true)}>
              <ProviderMark provider={provider} name={getProviderName(provider.id)} />{getProviderName(provider.id)}</button>)}
            <h3>本地直连</h3>
            {LOCAL_MODEL_SERVICES.map(service => <button key={service.id} type="button" onClick={() => void selectProvider(service.id, true)}>{service.name}</button>)}
          </div>
        </ModelFormDialog>}
        {deleteTarget && <ModelFormDialog title="删除供应商配置" description={'确认删除“' + getProviderConnectionName(deleteTarget) + '”？'}
          busy={deleting} onClose={() => setDeleteTarget('')}
          footer={<><button className="btn ghost" type="button" disabled={deleting} onClick={() => setDeleteTarget('')}>取消</button>
            <button className="btn danger" type="button" disabled={deleting} onClick={() => void deleteRelay(deleteTarget)}>{deleting ? '删除中…' : '确认删除'}</button></>}>
          <p className="mm-delete-description">本机保存的连接配置、密钥和相关自动路由将被移除，此操作不可撤销。</p>
        </ModelFormDialog>}
    </section>
    </PromptEnhancementSettingsBoundary>
  );
}

function headersFromRows(rows: Array<{ key: string; value: string }>): Record<string, string> {
  return Object.fromEntries(rows
    .map((row) => [row.key.trim(), row.value.trim()] as const)
    .filter(([key, value]) => key && value));
}

function moveItem<T>(items: T[], item: T, offset: -1 | 1): T[] {
  const index = items.indexOf(item);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function targetValue(target?: ModelRouteTarget): string {
  return target ? `${target.providerId}::${target.model}` : '';
}

function routeTargetName(target: ModelRouteTarget): string {
  return getProviderConnectionName(target.providerId) + ' · ' + target.model;
}
