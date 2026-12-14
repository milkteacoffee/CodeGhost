import { SettingsDisclosure } from './SettingsDisclosure';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Check, ChevronDown, Download, ExternalLink, LoaderCircle, Play, RefreshCw, Settings2 } from 'lucide-react';
import { getLoginBrowser } from '../api/browserPreference';
import { createOllamaClient, normalizeOllamaPullId, OLLAMA_PRESETS, type InstalledOllamaModel, type OllamaPreset, type OllamaProgress } from '../api/localOllama';
import { DEFAULT_OLLAMA_ADDRESS, ollamaOrigin, OLLAMA_PROVIDER } from '../api/ollamaEndpoint';
import { recommendOllamaModel, type OllamaRecommendation } from '../api/ollamaRecommendation';
import { getProviderOverride, resetProviderFailure, saveProviderOverride } from '../api/providerConfig';
import { flushPersistentKv } from '../api/persistentKv';
import { getLocalModelEnvironment, type LocalModelEnvironment } from '../api/systemResources';
import { useAppDispatch, useAppState } from '../store/store';
import { ModelSettingsDrawer } from './ModelSettingsDrawer';
import { MODEL_AUTO_SAVE_DELAY_MS, useAutoSave, type SaveLeaveGuard } from './useAutoSave';
import { AutoSaveIndicator } from './AutoSaveIndicator';
import type { ModelCapabilities } from '../api/providerConfig';
import { ModelCapabilityBadges } from './ModelCapabilityBadges';
import { modelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { BoundedSelect } from './BoundedSelect';
import { ProviderIcon } from './ProviderIcon';
import { ProviderOption } from './ProviderOption';
import { providerIconColorStyle } from './providerIconPalette';
import { LOCAL_MODEL_SERVICES, isLocalModelProvider } from '../api/localModelServices';
import { LocalServiceSettings } from './LocalServiceSettings';

const gib = 1024 ** 3;
const gb = 1000 ** 3;
const defaultOllamaPort = new URL(DEFAULT_OLLAMA_ADDRESS).port;
const buttonClass = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg bg-[var(--surface-control)]! px-3! py-1.5! text-sm text-[var(--ink)] transition-colors hover:bg-[var(--surface-hover)]! focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-50';
const fieldClass = 'h-9 min-w-0 flex-1 rounded-lg border-0 bg-[var(--surface-control)] px-3! text-sm outline-none transition-shadow focus-visible:ring-1 focus-visible:ring-[var(--accent)]';
type Operation = { kind: 'check' } | { kind: 'pull'; id: string } | { kind: 'load'; id: string };
type Feedback = { kind: Operation['kind']; message: string; error?: boolean };
const recommendationUnavailable = {
  'memory-unknown': '暂未读取到可用内存，可刷新后再试。',
  'memory-low': '当前可用内存不足。释放内存后再刷新。',
  'disk-low': '模型盘预计空间不足。腾出空间后再刷新。',
  catalog: '可在已安装模型中手动加载。',
};

export function LocalModelSettings({ onBusy, onBeforeLeave, embedded = false }: { onBusy: (busy: boolean) => void; onBeforeLeave?: SaveLeaveGuard; embedded?: boolean }) {
  const state = useAppState(['mmProvider']);
  const dispatch = useAppDispatch();
  const [busy, setBusy] = useState(false);
  const saveBoundary = useAutoSave(undefined, onBeforeLeave);
  const serviceId = isLocalModelProvider(state.mmProvider) ? state.mmProvider : OLLAMA_PROVIDER;
  const updateBusy = (value: boolean) => { setBusy(value); onBusy(value); };
  return <section className="local-model-services" aria-label="本地直连服务">
    {!embedded && <label className="local-service-selector">本地服务<BoundedSelect aria-label="选择本地服务" value={serviceId} disabled={busy}
      onChange={event => { const next = event.target.value;
        void saveBoundary.flush().then(saved => { if (saved) dispatch({ type: 'SET', payload: { mmProvider: next } }); }); }}
      renderOption={(id, content) => <ProviderOption providerId={id}>{content}</ProviderOption>}>
      {LOCAL_MODEL_SERVICES.map(service => <option key={service.id} value={service.id}>{service.name} · 本机直连</option>)}
    </BoundedSelect></label>}
    {serviceId === OLLAMA_PROVIDER ? <OllamaModelSettings onBusy={updateBusy} onBeforeLeave={guard => saveBoundary.register('service', guard)} />
      : <LocalServiceSettings key={serviceId} providerId={serviceId} onBusy={updateBusy} onBeforeLeave={guard => saveBoundary.register('service', guard)} />}
  </section>;
}

function OllamaModelSettings({ onBusy, onBeforeLeave }: { onBusy: (busy: boolean) => void; onBeforeLeave?: SaveLeaveGuard }) {
  const state = useAppState(['providerId', 'model', 'sending']);
  const dispatch = useAppDispatch();
  const [editingModel, setEditingModel] = useState('');
  const [capabilities, setCapabilities] = useState<Record<string, ModelCapabilities>>(() => getProviderOverride(OLLAMA_PROVIDER).modelCapabilities ?? {});
  const autoSave = useAutoSave(MODEL_AUTO_SAVE_DELAY_MS, onBeforeLeave);
  const changeCapabilities = (next: Record<string, ModelCapabilities>) => {
    setCapabilities(next);
    autoSave.schedule(JSON.stringify(next), async () => {
      saveProviderOverride(OLLAMA_PROVIDER, { modelCapabilities: next });
      await flushPersistentKv();
    }, OLLAMA_PROVIDER);
  };
  const [address, setAddress] = useState(() => ollamaOrigin(getProviderOverride(OLLAMA_PROVIDER).baseUrl ?? '') || DEFAULT_OLLAMA_ADDRESS);
  const [catalog, setCatalog] = useState<{ origin: string; models: InstalledOllamaModel[] }>();
  const [environment, setEnvironment] = useState<LocalModelEnvironment | null>();
  const [fit, setFit] = useState<OllamaRecommendation>();
  const [busy, setBusy] = useState<Operation>();
  const [progress, setProgress] = useState<OllamaProgress>();
  const [modelInput, setModelInput] = useState('');
  const [feedback, setFeedback] = useState<Feedback>();
  const request = useRef<AbortController | null>(null);
  const storedAddress = useRef(address);
  const origin = ollamaOrigin(address);
  const catalogMatches = Boolean(origin && origin === catalog?.origin);
  const installed = catalogMatches ? catalog!.models : [];
  const installedIds = new Set(installed.map(model => model.id.toLowerCase()));
  const recommendation = catalogMatches ? fit : undefined;
  const installedRecommendation = recommendation?.kind === 'installed' ? recommendation : undefined;
  const downloadRecommendation = recommendation?.kind === 'download' ? recommendation : undefined;
  const memory = environment?.availableMemoryBytes;
  const processors = environment?.logicalProcessors;
  const videoMemory = environment?.dedicatedVideoMemoryBytes;
  const diskSpace = origin && new URL(origin).port === defaultOllamaPort ? environment?.modelDiskAvailableBytes : undefined;
  const customId = normalizeOllamaPullId(modelInput);
  const invalidCustom = Boolean(modelInput.trim() && !customId);
  const customInstalled = installedIds.has(customId.toLowerCase());
  const percent = progress?.fraction == null ? undefined : Math.floor(progress.fraction * 100);

  const run = async (target: string, operation: Operation) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(operation);
    onBusy(true);
    setFeedback(undefined);
    setProgress(undefined);
    try {
      const client = createOllamaClient(target);
      if (operation.kind === 'check') {
        setCatalog(undefined);
        setFit(undefined);
      }
      if (operation.kind === 'pull') {
        setProgress({ phase: '准备' });
        await client.pull(operation.id, value => {
          if (request.current === controller) setProgress(value);
        }, controller.signal);
      }
      const [modelResult, deviceResult] = await Promise.allSettled([
        client.list(controller.signal),
        operation.kind === 'load' ? Promise.resolve(null) : getLocalModelEnvironment(),
      ]);
      if (request.current !== controller) return;
      const device = deviceResult.status === 'fulfilled' ? deviceResult.value : null;
      if (operation.kind !== 'load') setEnvironment(device);
      controller.signal.throwIfAborted();
      if (modelResult.status === 'rejected') throw modelResult.reason;
      const models = modelResult.value;
      setCatalog({ origin: client.origin, models });
      if (operation.kind !== 'check' && !models.some(model => model.id.toLowerCase() === operation.id.toLowerCase())) {
        throw new Error('Ollama 尚未列出该模型，请刷新模型列表。');
      }
      if (operation.kind !== 'load') {
        // Ollama exposes its catalog over HTTP. A custom local port can point
        // at another model store, so the host's default disk is not evidence.
        const estimate = device && new URL(client.origin).port !== defaultOllamaPort
          ? { ...device, modelDiskAvailableBytes: null } : device;
        const result = await recommendOllamaModel(estimate, models, id => client.supportsCompletion(id, controller.signal));
        if (request.current !== controller) return;
        controller.signal.throwIfAborted();
        setFit(result);
      }
      if (operation.kind === 'load') {
        const capabilities = await client.load(operation.id, controller.signal);
        if (request.current !== controller) return;
        const previous = getProviderOverride(OLLAMA_PROVIDER);
        const installedIds = new Set(models.map(model => model.id));
        const verified = ollamaOrigin(previous.baseUrl ?? '') === client.origin
          ? (previous.models ?? []).filter(id => installedIds.has(id)) : [];
        saveProviderOverride(OLLAMA_PROVIDER, {
          enabled: true, protocol: 'openai', baseUrl: client.origin + '/v1',
          models: [...new Set([...verified, operation.id])], flagshipModel: operation.id,
          modelCapabilities: { ...Object.fromEntries(verified.map(id => [id, previous.modelCapabilities?.[id] ?? { tools: false }])),
            [operation.id]: { ...capabilities, ...previous.modelCapabilities?.[operation.id], outputType: 'text' } },
        });
        resetProviderFailure(OLLAMA_PROVIDER);
        await flushPersistentKv();
        if (request.current !== controller) return;
        dispatch({ type: 'SET', payload: { providerId: OLLAMA_PROVIDER, model: operation.id, modelSelectionExplicit: true } });
        setFeedback({ kind: 'load', message: '已选用 ' + operation.id + (capabilities.tools ? '。' : ' · 文本对话模式') });
      } else if (operation.kind === 'pull') {
        setFeedback({ kind: 'pull', message: operation.id + ' 已下载。在已安装模型中点击「加载并使用」。' });
      }
    } catch (failure) {
      if (request.current === controller) {
        if (controller.signal.aborted) {
          setFeedback({ kind: operation.kind, message: operation.kind === 'pull' ? '已取消下载请求，可重新点击下载。' : '已取消等待。' });
        } else {
          setFeedback({ kind: operation.kind, error: true,
            message: failure instanceof Error ? failure.message : 'Ollama 操作失败，请重试。' });
        }
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(undefined);
        setProgress(undefined);
        onBusy(false);
      }
    }
  };

  useEffect(() => {
    void run(storedAddress.current, { kind: 'check' });
    return () => {
      const active = request.current;
      request.current = null;
      active?.abort();
      onBusy(false);
    };
  }, []);

  const loadButton = (id: string) => {
    const current = state.providerId === OLLAMA_PROVIDER && state.model === id
      && ollamaOrigin(getProviderOverride(OLLAMA_PROVIDER).baseUrl ?? '') === origin;
    const loading = busy?.kind === 'load' && busy.id === id;
    const label = loading ? '正在加载…' : current ? '已选 · 重新加载' : '加载并使用';
    return <button type="button" className={buttonClass} disabled={Boolean(busy) || state.sending}
      aria-label={label + ' ' + id}
      onClick={() => void run(address, { kind: 'load', id })}>
      {loading ? <LoaderCircle size={16} strokeWidth={1.5} className="motion-safe:animate-spin" />
        : current ? <Check size={16} strokeWidth={1.5} /> : <Play size={16} strokeWidth={1.5} />}
      {label}
    </button>;
  };
  const statusFor = (...kinds: Operation['kind'][]) => feedback && kinds.includes(feedback.kind) && <p
    role={feedback.error ? 'alert' : 'status'} className={'m-0 break-words text-sm ' + (feedback.error ? 'text-[var(--red)]' : 'text-muted')}>
    {feedback.message}
  </p>;
  const settingsButton = (id: string) => <button type="button" className={buttonClass}
    aria-label={`编辑 ${id} 的能力`} disabled={Boolean(busy)} onClick={() => {
      setCapabilities(getProviderOverride(OLLAMA_PROVIDER).modelCapabilities ?? {}); setEditingModel(id);
    }}><Settings2 size={15} /></button>;
  const downloadButton = (preset: OllamaPreset) => (
    <button type="button" className={buttonClass} disabled={Boolean(busy) || !catalogMatches}
      aria-label={'下载 ' + preset.name + ' 到本机'} onClick={() => void run(address, { kind: 'pull', id: preset.id })}>
      <Download size={16} strokeWidth={1.5} />下载
    </button>
  );

  return <section aria-label="本地模型" className="local-model-settings flex min-w-0 flex-col gap-3 py-2"
    style={providerIconColorStyle(OLLAMA_PROVIDER)}>
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <ProviderIcon provider={OLLAMA_PROVIDER} />
          <span className="ollama-accent font-medium">{busy?.kind === 'check' ? '正在连接 Ollama…' : catalogMatches ? 'Ollama 已连接' : 'Ollama 待连接'}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className={buttonClass} type="button" disabled={Boolean(busy) || !origin}
            onClick={() => void run(address, { kind: 'check' })}>
            <RefreshCw size={16} strokeWidth={1.5} className={busy?.kind === 'check' ? 'ollama-accent motion-safe:animate-spin' : ''} />刷新模型
          </button>
          {(busy?.kind === 'load' || busy?.kind === 'check') &&
            <button className={buttonClass} type="button" onClick={() => request.current?.abort()}>取消等待</button>}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted" aria-label="本机资源">
        {memory != null && <span>可用内存 {(memory / gib).toFixed(1)} GiB</span>}
        {processors != null && <span>{processors} 个逻辑处理器</span>}
        {videoMemory != null && <span>独立显存容量 {(videoMemory / gib).toFixed(1)} GiB</span>}
        {environment?.unifiedMemory && <span>统一内存</span>}
        {diskSpace != null && <span title="按本机 Ollama 配置估算">模型盘约 {(diskSpace / gb).toFixed(1)} GB 可用</span>}
      </div>
      {statusFor('check')}
    </div>
    {!installedRecommendation && <section aria-label="本机推荐" className="flex flex-col gap-2 rounded-xl bg-[var(--surface-control)] px-4 py-3">
      <h3 className="m-0 text-xs font-medium text-muted">本机推荐</h3>
      {downloadRecommendation ? <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <strong className="text-sm font-semibold">{downloadRecommendation.preset.name}</strong>
          <p className="m-0 text-xs text-muted">约 {downloadRecommendation.preset.diskGB} GB · 建议预留 {downloadRecommendation.preset.memoryGiB} GiB 内存 · {downloadRecommendation.preset.use}
            {!downloadRecommendation.diskEstimated && ' · 模型盘空间待核对'}
          </p>
        </div>
        {downloadButton(downloadRecommendation.preset)}
      </div> : <p role="status" className="m-0 text-sm text-muted">
        {recommendation?.kind === 'unavailable' ? recommendationUnavailable[recommendation.reason]
          : busy?.kind === 'check' ? '正在检测本机环境…' : '连接 Ollama 后显示推荐。'}
      </p>}
    </section>}
    <section aria-label="已安装模型" className="flex min-w-0 flex-col gap-2">
      <h3 className="ollama-heading m-0 text-sm font-semibold"><ProviderIcon provider={OLLAMA_PROVIDER} />
        已安装模型 {catalogMatches && <span className="ollama-model-count">· {installed.length}</span>}</h3>
      {catalogMatches && !installed.length && <p className="m-0 text-sm text-muted">当前 Ollama 没有模型。下载后会自动出现在这里。</p>}
      <ul className="m-0 list-none divide-y divide-[var(--border-subtle)] p-0">
        {installedRecommendation && <li aria-label="本机推荐" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--surface-control)] px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-muted">本机推荐</div>
            <strong className="break-all text-sm font-semibold">{installedRecommendation.preset?.name ?? installedRecommendation.model.id}</strong>
            <ModelCapabilityBadges value={modelCapabilityPresentation(installedRecommendation.model.id, capabilities[installedRecommendation.model.id])} />
            <p className="m-0 text-xs text-muted">已安装 · {installedRecommendation.preset?.use ?? '可用于本地对话'}</p>
          </div>
        <div className="flex items-center gap-2">{loadButton(installedRecommendation.model.id)}
          {settingsButton(installedRecommendation.model.id)}</div>
        </li>}
        {installed.filter(model => model.id !== installedRecommendation?.model.id).map(model => {
          const preset = OLLAMA_PRESETS.find(entry => entry.id === model.id.toLowerCase());
          return <li key={model.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <div className="min-w-0 flex-1">
              <strong className="break-all text-sm font-semibold">{preset?.name ?? model.id}</strong>
              <ModelCapabilityBadges value={modelCapabilityPresentation(model.id, capabilities[model.id])} />
              <p className="m-0 text-xs text-muted">{model.parameters && model.parameters + ' · '}{(model.size / gib).toFixed(2)} GiB 磁盘占用</p>
            </div>
            <div className="flex items-center gap-2">{loadButton(model.id)}
              {settingsButton(model.id)}
            </div>
          </li>;
        })}
      </ul>
      {statusFor('load')}
    </section>
    <section aria-label="下载 Ollama 模型" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-sm font-semibold">下载 Ollama 模型</h3>
        <button type="button" className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          onClick={() => void invoke('open_external_https_url', { url: 'https://ollama.com/library', browser: getLoginBrowser() })
            .catch(() => setFeedback({ kind: 'pull', error: true, message: '模型库地址为 https://ollama.com/library。' }))}>
          浏览模型库<ExternalLink size={13} strokeWidth={1.5} />
        </button>
      </div>
      <form className="flex flex-col gap-2" onSubmit={event => {
        event.preventDefault();
        if (catalogMatches && customId && !customInstalled) void run(address, { kind: 'pull', id: customId });
      }}>
        <label htmlFor="ollama-model-id" className="text-xs text-muted">按模型名或标签下载</label>
        <div className="flex flex-wrap items-center gap-2">
          <input id="ollama-model-id" type="text" spellCheck={false} autoComplete="off" maxLength={256} value={modelInput}
            placeholder="例如 qwen3:8b" disabled={Boolean(busy)} className={fieldClass} aria-invalid={invalidCustom}
            aria-describedby={invalidCustom ? 'ollama-model-error' : undefined}
            onChange={event => setModelInput(event.target.value)} />
          <button className={buttonClass} type="submit" disabled={Boolean(busy) || !catalogMatches || !customId || customInstalled}>
            {customInstalled ? <Check size={16} strokeWidth={1.5} /> : <Download size={16} strokeWidth={1.5} />}
            {customInstalled ? '已安装' : '下载到本机'}
          </button>
        </div>
        {invalidCustom && <p id="ollama-model-error" className="m-0 text-xs text-muted">请输入模型名，可带标签，如 qwen3:8b。</p>}
      </form>
      {busy?.kind === 'pull' && <div className="flex min-w-0 flex-col gap-2 rounded-xl bg-[var(--surface-control)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="min-w-0 break-all text-sm font-medium">{busy.id}</strong>
          <button className={buttonClass} type="button" onClick={() => request.current?.abort()}>取消下载</button>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted">
          <progress className="min-w-0 flex-1 accent-[var(--accent)]" aria-label={busy.id + ' 下载进度'} max="100" value={percent} />
          <span>{progress?.phase ?? '准备'}{percent === undefined ? '' : ' ' + percent + '%'}</span>
        </div>
      </div>}
      {statusFor('pull')}
      <ul className="m-0 list-none divide-y divide-[var(--border-subtle)] p-0">
        {OLLAMA_PRESETS.filter(preset => preset.id !== (installedRecommendation?.preset?.id ?? downloadRecommendation?.preset.id)).map(preset => <li key={preset.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
          <div className="min-w-0 flex-1">
            <strong className="text-sm font-semibold">{preset.name}</strong>
            <p className="m-0 text-xs text-muted">约 {preset.diskGB} GB · 建议预留 {preset.memoryGiB} GiB 内存 · {preset.use}</p>
          </div>
          {installedIds.has(preset.id) ? <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            <Check size={14} strokeWidth={1.5} />已安装
          </span> : downloadButton(preset)}
        </li>)}
      </ul>
    </section>
    <SettingsDisclosure className="group rounded-lg bg-[var(--surface-control)] px-3" label={<>
        Ollama 连接设置 <ChevronDown size={16} strokeWidth={1.5} className="transition-transform group-open:rotate-180" />
      </>}>

      <form className="flex flex-col gap-2 pb-3" onSubmit={event => {
        event.preventDefault();
        if (origin) void run(address, { kind: 'check' });
      }}>
        <label htmlFor="ollama-address" className="text-xs text-muted">本机 Ollama 地址</label>
        <div className="flex flex-wrap items-center gap-2">
          <input id="ollama-address" type="text" spellCheck={false} value={address} disabled={Boolean(busy)}
            className={fieldClass} onChange={event => { setAddress(event.target.value); setFeedback(undefined); }} />
          <button className={buttonClass} type="submit" disabled={Boolean(busy) || !origin}>连接</button>
        </div>
        {!origin && <p className="m-0 text-xs text-muted">请输入本机回环地址，例如 http://127.0.0.1:11434。</p>}
      </form>
    </SettingsDisclosure>
    {editingModel && <ModelSettingsDrawer key={editingModel} providerId={OLLAMA_PROVIDER} providerName="Ollama"
      model={editingModel} protocol="openai" baseUrl={address} capabilities={capabilities} catalog={{}}
      endpoints={[]} generation={{}} local onCapabilitiesChange={changeCapabilities} onGenerationChange={() => {}}
      status={<><AutoSaveIndicator status={autoSave.status} error={autoSave.error} />
        {autoSave.status === 'error' && <button type="button" className={buttonClass} onClick={() => void autoSave.retry()}>重试保存</button>}</>}
      onBeforeLeave={guard => autoSave.register('drawer', guard)}
      onClose={() => { void autoSave.flush().then(saved => { if (saved) setEditingModel(''); }); }} />}
  </section>;
}
