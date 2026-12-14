// ══════════════════════════════════════════════════
// 模型面板：两栏树状（供应商+品牌图标 | 模型）
// ══════════════════════════════════════════════════
import { useEffect, useRef, useState } from 'react';
import { useAppState, useAppDispatch, useToast } from '../store/store';
import { providerById } from '../data/providers';
import { getConfiguredModels, getConfiguredProviderIds, getModelRoutingConfig, getProviderOverride, isProviderConnectionComplete } from '../api/providerConfig';
import { I } from './Icons';
import { ProviderMark } from './ProviderMark';
import { getReasoningCapability, selectedReasoningLevel } from '../api/modelReasoning';
import { ModelReasoningControls } from './ModelReasoningControls';
import { Tooltip } from './Tooltip';
import { useBoundedMenu } from './useBoundedMenu';
import { getApiKey, listConfiguredProviders } from '../api/keyring';
import { getKeyGroupName, getProviderConnectionName, getProviderName, getProviderRootId, groupProviderConnections, listRelayGroupIds } from '../api/providerKeyGroups';
import { BoundedSelect } from './BoundedSelect';
import { getSettingsAdvanced } from '../api/settingsViewPrefs';
import './provider-key-groups.css';
import { modelOutputProfile, readModelGenerationEndpoints } from '../api/modelOutput';
import { modelCapabilityPresentation, modelInputDescription } from '../api/modelCapabilityPresentation';
import { ModelCapabilityBadges } from './ModelCapabilityBadges';
import { ModelBrandIcon } from './ModelBrandIcon';
import { ActionButton } from './ActionTooltip';
import { RefreshCw } from 'lucide-react';
import { ideConfiguration } from '../api/ideConfiguration';
import { readPersistentItem } from '../api/persistentKv';
import type { PowerLevel } from '../data/types';

export function ModelPanel({ selection, onGenerationSelect, onTextSelect, reasoningDisabled, boundReasoning }: {
  selection?: { providerId: string; model: string }; onGenerationSelect?: (selection: { providerId: string; model: string }) => void;
  onTextSelect?: () => void;
  reasoningDisabled?: boolean; boundReasoning?: PowerLevel;
}) {
  const state = useAppState(['model', 'modelSelectionExplicit', 'power', 'providerId', 'sessionId', 'thinking']);
  const dispatch = useAppDispatch();
  const toast = useToast();
  const ref = useRef<HTMLDivElement>(null);
  useBoundedMenu(ref, { side: 'top', align: 'end', onDismiss: () => dispatch({ type: 'SET', payload: { modelPanelOpen: false } }) });
  const [configuredIds, setConfiguredIds] = useState<string[] | null>(null);
  const [credentialError, setCredentialError] = useState('');
  const [reloadVersion,setReloadVersion]=useState(0);
  const [refreshing,setRefreshing]=useState(false);
  const refreshingRef = useRef(false);

  const currentSelection = selection ?? { providerId: state.providerId, model: state.model };
  const reasoning = getReasoningCapability(currentSelection);
  const [browsedId, setBrowsedId] = useState(currentSelection.providerId);
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const selectingRef = useRef(false);
  const aliveRef = useRef(true);
  const selectionIdentity = JSON.stringify([state.sessionId, state.providerId, state.model, state.modelSelectionExplicit, currentSelection.providerId, currentSelection.model]);
  const latest = useRef(selectionIdentity);
  const selectionRevision = useRef(0);
  if (latest.current !== selectionIdentity) { latest.current = selectionIdentity; selectionRevision.current++; }
  const visibleProvs = groupProviderConnections(configuredIds ?? []);
  const effectiveBrowsedId = configuredIds?.includes(browsedId) ? browsedId : configuredIds?.[0];
  const p = providerById(effectiveBrowsedId ?? currentSelection.providerId);
  const connectionName = getProviderConnectionName(p.id);
  const browsedRootId = getProviderRootId(p.id);
  const browsedGroups = visibleProvs.find(group => group.providerId === browsedRootId)?.connectionIds ?? [];
  const routing = getModelRoutingConfig();
  const advanced = getSettingsAdvanced();
  const providerModels = effectiveBrowsedId ? getConfiguredModels(p) : [];
  const generationEndpoints = readModelGenerationEndpoints();
  const providerOverride = getProviderOverride(p.id);
  const currentOverride = getProviderOverride(currentSelection.providerId);
  const currentCapability = modelCapabilityPresentation(currentSelection.model, currentOverride.modelCapabilities?.[currentSelection.model],
    currentOverride.catalogCapabilities?.[currentSelection.model], modelOutputProfile(currentSelection.providerId, currentSelection.model));
  const noConnectedProviders = configuredIds !== null && visibleProvs.length === 0 && !credentialError;
  const openModelCenter = () => dispatch({ type: 'SET', payload: { modelPanelOpen: false, modalModels: true } });
  const relayReasoningConfigurable = configuredIds?.includes(currentSelection.providerId)
    && providerById(currentSelection.providerId).type === 'relay'
    && getConfiguredModels(providerById(currentSelection.providerId)).includes(currentSelection.model)
    && modelOutputProfile(currentSelection.providerId, currentSelection.model).type === 'text';
  const configureThinking = () => dispatch({ type: 'SET', payload: {
    modelPanelOpen: false, modalModels: true, mmProvider: currentSelection.providerId,
    settingsModelFocus: { reasoningModel: currentSelection.model },
  } });
  const editRelayName = () => dispatch({ type: 'SET', payload: {
    modelPanelOpen: false, modalModels: true, mmProvider: browsedRootId, settingsModelFocus: 'name',
  } });

  const refresh = async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true); setSelectionError('');
    let read = false;
    try {
      await readPersistentItem('codeghost.provider-config.v1');
      read = true;
      const current = await ideConfiguration();
      const provider = current.providers.find(item => item.id === effectiveBrowsedId && item.enabled);
      if (provider) {
        await ideConfiguration({ action: 'refreshModels', providerId: provider.id, revision: current.revision });
      }
      if (aliveRef.current) toast(provider ? '供应商与模型目录已刷新，原选择保留' : '供应商与已保存模型已刷新');
    } catch (error) {
      if (aliveRef.current) setSelectionError(error instanceof Error ? error.message : '刷新未完成，原配置已保留');
    } finally {
      refreshingRef.current = false;
      if (aliveRef.current) { if (read) setReloadVersion(value => value + 1); setRefreshing(false); }
    }
  };

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // 快捷选择器只展示已经保存密钥的供应商；完整支持目录仍保留在设置 → 模型。
  useEffect(() => {
    let alive = true;
    const candidateIds = getConfiguredProviderIds();
    listConfiguredProviders(candidateIds)
      .then(async (ids) => {
        const ready = await Promise.all(ids.map(async (id) => {
          const apiKey = await getApiKey(id);
          return getProviderOverride(id).enabled !== false && isProviderConnectionComplete(id, Boolean(apiKey), apiKey) ? id : null;
        }));
        if (!alive) return;
        setCredentialError('');
        setConfiguredIds(ready.filter((id): id is string => id !== null));
        // 查看连接列表不能静默切换模型；不在列表中的选择由用户明确修正。
      })
      .catch((error) => {
        if (!alive) return;
        setConfiguredIds([]);
        setCredentialError(error instanceof Error ? error.message : '系统凭据读取失败');
      });
    return () => { alive = false; };
  }, [dispatch,reloadVersion]);

  // 浏览只保留在此面板；关闭即丢弃，也使在途凭据检查失效。
  useEffect(() => {
    const close = () => {
      aliveRef.current = false;
      dispatch({ type: 'SET', payload: { modelPanelOpen: false } });
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [dispatch]);

  const pickProvider = (id: string) => {
    if (selectingRef.current || !configuredIds?.includes(id)) return;
    setBrowsedId(id);
    setSelectionError('');
  };

  const browseProvider = (id: string) => {
    const connections = visibleProvs.find(group => group.providerId === id)?.connectionIds ?? [];
    const preferred = connections.includes(currentSelection.providerId) ? currentSelection.providerId : connections[0];
    if (preferred) pickProvider(preferred);
  };

  const pickModel = async (model: string) => {
    if (selectingRef.current || !effectiveBrowsedId) return;
    selectingRef.current = true;
    setSelecting(true);
    setSelectionError('');
    const providerId = effectiveBrowsedId;
    const expected = selectionRevision.current;
    const connection = JSON.stringify(getProviderOverride(providerId));
    try {
      const apiKey = await getApiKey(providerId);
      if (!aliveRef.current || selectionRevision.current !== expected) return;
      if (getProviderOverride(providerId).enabled === false ||
          JSON.stringify(getProviderOverride(providerId)) !== connection ||
          !isProviderConnectionComplete(providerId, Boolean(apiKey), apiKey) ||
          !getConfiguredModels(providerById(providerId)).includes(model)) {
        setSelectionError('这个连接或模型已变更，请重新打开模型列表');
        return;
      }
      const output = modelOutputProfile(providerId, model);
      if (output.type !== 'text') {
        if (output.ambiguous) { setSelectionError('此模型配置了多种输出类型，请在设置 → 模型明确类型后选择'); return; }
        if (!onGenerationSelect) { setSelectionError('请在对话输入框选择生成模型'); return; }
        onGenerationSelect({ providerId, model });
        dispatch({ type: 'SET', payload: { modelPanelOpen: false } });
        return;
      }
      onTextSelect?.();
      const capability = getReasoningCapability({ providerId, model });
      dispatch({ type: 'SET', payload: { providerId, mmProvider: providerId, model, modelSelectionExplicit: true, modelPanelOpen: false,
        power: selectedReasoningLevel(capability, getProviderOverride(providerId).modelCapabilities?.[model]?.reasoningLevel ?? state.power),
        thinking: capability.kind === 'always' || (capability.kind === 'effort' && !capability.canDisable) ? true : state.thinking } });
      toast(`已切换模型：${getProviderConnectionName(providerId)} · ${model}，下次请求生效${routing.strategy === 'architect-executor' ? '（暂不使用多模型分工）' : ''}`);
    } catch {
      if (aliveRef.current && selectionRevision.current === expected) setSelectionError('暂时无法读取密钥，请重试或打开设置 → 模型');
    } finally {
      selectingRef.current = false;
      if (aliveRef.current) setSelecting(false);
    }
  };

  return (
    <div className="composer-dropdown model-dropdown mp-tree-wrap" ref={ref}>
      <div className="mp-tree">
        <ModelReasoningControls capability={reasoning} thinking={boundReasoning ? true : state.thinking} power={boundReasoning ?? state.power}
          disabled={reasoningDisabled || Boolean(boundReasoning)}
          onChange={payload => dispatch({ type: 'SET', payload })} onConfigure={relayReasoningConfigurable ? configureThinking : undefined} />
        <div className="model-picker-toolbar"><span>{selecting ? '正在检查连接…' : '供应商与模型'}</span>
          <ActionButton aria-label="刷新供应商与模型" hint="重新读取本机配置，并刷新当前供应商的模型目录；保留原选择" disabled={refreshing || selecting} onClick={() => void refresh()}><RefreshCw size={14} className={refreshing ? 'ide-spinner' : ''} /></ActionButton>
        </div>
        <p className="mp-current-capability">{modelInputDescription(currentCapability)}</p>
        {selectionError && <div className="mp-empty error" role="alert">{selectionError}</div>}
        {/* 两栏主体 */}
        {credentialError ? (
          <div className="mp-empty error" role="alert">暂时无法读取已保存的连接，请重新连接模型。<details><summary>查看详情</summary><small>{credentialError}</small></details></div>
        ) : configuredIds === null ? (
          <div className="mp-empty">正在读取已连接供应商…</div>
        ) : noConnectedProviders ? (
          <div className="mp-empty">
            <span>还没有连接模型</span>
            <small>连接后即可选择模型并开始使用</small>
            <Tooltip label="连接模型" description="在设置中手动填写密钥、选择模型并配置协议。" placement="top">
              <button className="mp-tree-item mp-manage" onClick={openModelCenter} aria-label="连接模型">
                <I name="i-neuron" size={15} />
                连接模型
              </button>
            </Tooltip>
          </div>
        ) : <div className="mp-cols">
          <div className="mp-col mp-col-prov">
            <div className="mp-col-h">供应商</div>
            {visibleProvs.map(group => {
              const provider = providerById(group.providerId);
              const name = getProviderName(group.providerId);
              return <Tooltip key={provider.id} label={'选择 ' + name} description={provider.desc} placement="left">
                <button className={'mp-tree-item ' + (provider.id === browsedRootId ? 'on' : '')}
                  onClick={() => browseProvider(provider.id)} disabled={selecting}
                  aria-pressed={provider.id === browsedRootId} aria-label={'选择供应商：' + name}>
                  <ProviderMark provider={provider} name={name} size={16} />
                  <span className="mp-tree-name">{name}</span>
                  {getProviderRootId(currentSelection.providerId) === provider.id &&
                    <I name="i-check" size={11} className="mp-tree-check" />}
                </button>
              </Tooltip>;
            })}
          </div>
          <div className="mp-col mp-col-models">
            {advanced && listRelayGroupIds(p.id).length > 1 && <div className="mp-key-group">
              <label htmlFor="model-panel-key-group">密钥分组（仅浏览，点选模型后生效）</label>
              <BoundedSelect id="model-panel-key-group" aria-label="模型密钥分组" value={effectiveBrowsedId}
                disabled={selecting} onChange={event => pickProvider(event.target.value)}>
                {browsedGroups.map(id => <option key={id} value={id}>{getKeyGroupName(id)}</option>)}
              </BoundedSelect>
            </div>}
            <div className="mp-col-h flex items-center gap-1">
              <span className="min-w-0 truncate" title={connectionName}>模型 · {connectionName}</span>
              {p.type === 'relay' && <Tooltip label="修改中转站名称">
                <button type="button" className="icon-btn" disabled={selecting} onClick={editRelayName}>
                  <I name="i-edit" size={14} />
                </button>
              </Tooltip>}
            </div>
            {providerModels.map((m) => {
              const profile = modelOutputProfile(p.id, m, { endpoints: generationEndpoints,
                capabilities: providerOverride.modelCapabilities ?? {}, catalog: providerOverride.catalogCapabilities ?? {} });
              return <Tooltip key={m} label={`选择模型：${m}`} description={profile.type !== 'text'
                ? `在当前对话使用此${profile.label}模型。输入提示词后发送，结果直接显示在对话中；不会自动更换密钥分组。`
                : `使用 ${connectionName} 的 ${m} 执行当前任务。模型能力、速度和额度消耗可能不同。`} placement="left">
                <button
                  className={`mp-tree-item ${p.id === currentSelection.providerId && m === currentSelection.model ? 'on' : ''}`}
                  onClick={() => void pickModel(m)}
                  disabled={selecting}
                  aria-label={`选择模型：${m}`}
                  aria-pressed={p.id === currentSelection.providerId && m === currentSelection.model}
                >
                  <ModelBrandIcon modelId={m} size={20} />
                  <span className="mp-tree-name" title={m}>{m}</span><ModelCapabilityBadges value={modelCapabilityPresentation(m, providerOverride.modelCapabilities?.[m], providerOverride.catalogCapabilities?.[m], profile)} />
                  {p.id === currentSelection.providerId && m === currentSelection.model && <I name="i-check" size={11} className="mp-tree-check" />}
                </button>
              </Tooltip>;
            })}
          </div>
        </div>}
        {/* 底部管理入口 */}
        {!noConnectedProviders && <div className="mp-foot">
          {advanced && routing.strategy === 'architect-executor' && <Tooltip label={state.modelSelectionExplicit ? '恢复多模型分工' : '多模型分工已启用'} description="手动选模仅覆盖当前分工方式，不删除已保存配置；恢复后按架构模型和执行模型分工。" placement="top">
            <button className="mp-tree-item mp-manage" onClick={() => {
              dispatch({ type: 'SET', payload: { modelSelectionExplicit: false } });
              toast('已恢复多模型分工，下次请求生效');
            }} aria-label="恢复多模型分工" disabled={!state.modelSelectionExplicit}>
              {state.modelSelectionExplicit ? '手动模型优先 · 恢复多模型分工' : '多模型分工已启用'}
            </button>
          </Tooltip>}
          <Tooltip label="连接模型" description="在设置中手动填写密钥、选择模型并配置协议。" placement="top">
            <button
              className="mp-tree-item mp-manage"
              onClick={openModelCenter}
              aria-label="连接模型"
            >
            <I name="i-neuron" size={15} />
              连接模型
            </button>
          </Tooltip>
        </div>}
      </div>
    </div>
  );
}
