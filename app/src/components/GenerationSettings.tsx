import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { setApiKey } from '../api/keyring';
import { GENERATION_CHANGED, GENERATION_PRESETS, generationCredentialId, generationHealthKey, getGenerationEndpoints, saveGenerationEndpoints, validateGenerationEndpoint } from '../api/generation/registry';
import { listGenerationUsage } from '../api/generation/pipeline';
import { probeGenerationConnection } from '../api/generation/probe';
import { getEndpointHealth } from '../api/providerHealth';
import type { GenerationEndpoint, GenerationEndpointKind, GenerationShape } from '../api/generation/types';
import type { AudioFormat } from '../api/audioAttachments';
import './generation-settings.css';
import { TipText, Tooltip } from './Tooltip';
import { BoundedSelect } from './BoundedSelect';
import { connectionGenerationEndpoints, savedSettingsModels } from '../api/modelSettingsPresentation';
import { getProviderOverride } from '../api/providerConfig';
import { GenerationCredentialPicker } from './GenerationCredentialPicker';
import { generationProtocols, generationRequestPreview } from '../api/generation/protocols';
import type { StudioKind } from '../api/generation/studioDefaults';
import { MODEL_AUTO_SAVE_DELAY_MS, useAutoSave } from './useAutoSave';
import { AutoSaveIndicator } from './AutoSaveIndicator';
import { flushPersistentKv } from '../api/persistentKv';
import { GeminiCacheManager } from './GeminiCacheManager';

const KINDS: GenerationEndpointKind[] = ['image', 'image-edit', 'audio-speech', 'audio-sfx', 'video', 'audio-transcription'];
const splitValues = (value: string) => value.split(/[,，\n]/).map(entry => entry.trim()).filter(Boolean);

export function GenerationHealthOverview({ providerId }: { providerId: string }) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener(GENERATION_CHANGED, refresh);
    return () => window.removeEventListener(GENERATION_CHANGED, refresh);
  }, []);
  let endpoints: GenerationEndpoint[];
  try { endpoints = getGenerationEndpoints(); } catch (error) { return <div role="alert">{String(error)}</div>; }
  const usage = listGenerationUsage();
  endpoints = connectionGenerationEndpoints(endpoints, providerId, savedSettingsModels(getProviderOverride(providerId)),
    new Set(usage.map(entry => entry.endpointId)));
  if (!endpoints.length) return null;
  return <section className="set-sec" aria-label="生成端点健康与用量" data-revision={revision}>
    <h3>当前连接 · 生成记录</h3>
    <p className="hint"><TipText label="生成记录说明" description="仅显示当前连接已保存或使用的模型；费用为本地估算，不是供应商账单。">费用说明</TipText></p>
    {endpoints.map(endpoint => {
      const recent = usage.filter(entry => entry.endpointId === endpoint.id);
      const failures = recent.filter(entry => entry.status === 'failed').length;
      const last = recent.at(-1);
      return <div className="set-row" key={endpoint.id}><div className="grow"><div className="lbl">{endpoint.label} · {endpoint.kind}</div>
        <div className="hint">{endpoint.enabled ? getEndpointHealth(generationHealthKey(endpoint.id)).status : '未启用'} · 未完成真实验收 · 近期{recent.length}次 / {failures}次失败</div>
        {last && <div className="hint">最近一次：{last.at} · {last.estimate === undefined ? '费用未知' : `${last.currency} ${last.estimate.toFixed(4)}（配置估计）`} · {last.charged === 'possible' ? '请核对供应商账单' : '未请求端点'}</div>}
        {endpoint.shape==='gemini-content-image'&&endpoint.models.map(model=><GeminiCacheManager key={model} endpoint={endpoint} model={model}/>)}
      </div></div>;
    })}
  </section>;
}

export function GenerationProtocolPreview({ endpoint, custom = '', reference = false, label = '生成实际请求地址' }: {
  endpoint: GenerationEndpoint; custom?: string; reference?: boolean; label?: string;
}) {
  let preview: string;
  try {
    const mapping = endpoint.shape === 'custom' && custom.trim() ? JSON.parse(custom) : endpoint.custom;
    preview = generationRequestPreview({ ...endpoint, custom: mapping }, reference);
  }
  catch (error) {
    const message = error instanceof SyntaxError ? '请修复自定义生成映射 JSON 后核对请求地址'
      : error instanceof Error ? error.message : String(error);
    return <p role="alert" className="hint">{message}</p>;
  }
  return <div className="generation-protocol-preview">
    <output aria-label={label}>{preview}</output>
    {endpoint.shape === 'openai-images' && <p className="hint">文生图使用 /images/generations；提供参考图时使用 /images/edits（multipart/form-data）。不是 Chat Completions，也不是 Responses 对话接口。</p>}
  </div>;
}

export function GenerationSettings({ initialEndpoint, suggestedProviderId, initialKind, simplified = false, fixedEndpoint = false, onSaved, onBeforeLeave }: {
  initialEndpoint?: GenerationEndpoint; suggestedProviderId?: string; initialKind?: StudioKind;
  simplified?: boolean; fixedEndpoint?: boolean; onSaved?: (endpoint: GenerationEndpoint) => void;
  onBeforeLeave?: (guard?: () => Promise<boolean>) => void;
} = {}) {
  const [endpoints, setEndpoints] = useState<GenerationEndpoint[]>(() => { try { return getGenerationEndpoints().filter(endpoint => !endpoint.managedByModel); } catch { return []; } });
  const initialPreset = GENERATION_PRESETS.find(entry => entry.kind === initialKind) || GENERATION_PRESETS[0];
  const freshPreset = (preset: GenerationEndpoint) => ({ ...structuredClone(preset),
    id: `${preset.id.slice(0, 40)}-${crypto.randomUUID().slice(0, 8)}` });
  const [draft, setDraft] = useState<GenerationEndpoint>(() => {
    if (initialEndpoint) { return structuredClone(initialEndpoint); }
    return simplified ? freshPreset(initialPreset) : structuredClone(initialPreset);
  });
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [key, setKey] = useState('');
  const [modelsText, setModelsText] = useState(draft.models.join(', '));
  const [sizesText, setSizesText] = useState(draft.limits?.sizes?.join(', ') || '');
  const [voicesText, setVoicesText] = useState(draft.limits?.voices?.join(', ') || '');
  const [downloadHostsText, setDownloadHostsText] = useState(draft.downloadHosts?.join(', ') || '');
  const [audioFormatsText, setAudioFormatsText] = useState(draft.limits?.audioFormats?.join(', ') || '');
  const [custom, setCustom] = useState(draft.custom ? JSON.stringify(draft.custom, null, 2) : '');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const autoSave = useAutoSave(MODEL_AUTO_SAVE_DELAY_MS);
  const identity = JSON.stringify([draft, key, modelsText, sizesText, voicesText, downloadHostsText, audioFormatsText, custom]);
  const scheduledIdentity = useRef(identity);
  const latestIdentity = useRef(identity);
  useLayoutEffect(() => { latestIdentity.current = identity; }, [identity]);
  const change = (patch: Partial<GenerationEndpoint>) => setDraft(value => ({ ...value, ...patch }));
  const choose = (endpoint: GenerationEndpoint) => { setDraft(structuredClone(endpoint)); setCustom(endpoint.custom ? JSON.stringify(endpoint.custom, null, 2) : '');
    setModelsText(endpoint.models.join(', ')); setSizesText(endpoint.limits?.sizes?.join(', ') || ''); setVoicesText(endpoint.limits?.voices?.join(', ') || ''); setDownloadHostsText(endpoint.downloadHosts?.join(', ') || ''); setAudioFormatsText(endpoint.limits?.audioFormats?.join(', ') || ''); setKey(''); setMessage(''); };
  const candidate = () => validateGenerationEndpoint({ ...draft, models: splitValues(modelsText), downloadHosts: splitValues(downloadHostsText),
    limits: { ...draft.limits, sizes: splitValues(sizesText), voices: splitValues(voicesText),
      audioFormats: draft.kind === 'audio-transcription' && audioFormatsText.trim() ? splitValues(audioFormatsText) as AudioFormat[] : undefined },
    custom: draft.shape === 'custom' && custom.trim() ? JSON.parse(custom) : undefined });
  const save = async () => {
    setBusy(true); setMessage('');
    try {
      const endpoint = candidate();
      const current = getGenerationEndpoints().filter(endpoint => !endpoint.managedByModel);
      if (key.trim()) {
        if (endpoint.providerId) throw new Error('复用文本凭据时禁止在此覆盖文本Key，请清空密钥输入');
        await setApiKey(generationCredentialId(endpoint), key.trim());
      }
      const next = [...current.filter(entry => entry.id !== endpoint.id), endpoint];
      saveGenerationEndpoints(next); await flushPersistentKv(); setEndpoints(next);
      if (latestIdentity.current === identity) {
        scheduledIdentity.current = JSON.stringify([draft, '', modelsText, sizesText, voicesText, downloadHostsText, audioFormatsText, custom]);
        setKey('');
      }
      if (!fixedEndpoint) setDraft(endpoint);
      onSaved?.(endpoint);
      setMessage('已保存配置。未发起付费生成；使用时仍须逐次确认费用与输出路径。');
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); if (fixedEndpoint) throw error; }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (fixedEndpoint && identity !== scheduledIdentity.current) {
      scheduledIdentity.current = identity;
      autoSave.schedule(identity, save, 'endpoint:' + draft.id);
    }
  }, [fixedEndpoint, identity, busy, autoSave, save, draft.id]);
  useEffect(() => {
    onBeforeLeave?.(() => autoSave.flush());
    return () => onBeforeLeave?.(undefined);
  });
  const probe = async () => {
    setBusy(true); setMessage('');
    try { setMessage(await probeGenerationConnection(candidate())); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (fixedEndpoint && (!window.confirm('删除此模型的接口配置？凭据和已生成文件会保留。') || !(await autoSave.flush()))) return;
    try { const next = getGenerationEndpoints().filter(endpoint => !endpoint.managedByModel && endpoint.id !== draft.id); saveGenerationEndpoints(next); setEndpoints(next); setMessage('端点配置已删除；系统凭据保留，未删除任何素材。'); }
    catch (error) { setMessage(String(error)); }
  };
  const advancedRequired = draft.shape === 'custom' || draft.kind === 'audio-transcription';
  const advanced = !simplified || showAdvanced || advancedRequired;
  return <section className="set-sec generation-settings" aria-label="多模态与生成配置"
    data-simplified={simplified} data-advanced={advanced}>
    {!fixedEndpoint && <h3>多模态与生成</h3>}
    {simplified && !fixedEndpoint && <p className="hint">首次连接只需选服务、核对模型并保存密钥。已有供应商可直接引用；不会自动生成或收费。</p>}
    <div className="generation-advanced" hidden={fixedEndpoint}>
    <p className="hint"><TipText label="生成配置说明" description="未配置时不生成文件；失败不落占位资源。视频须显式映射，可选同源异步轮询。">配置说明</TipText></p>
    <p className="hint">普通使用只需在上方配置供应商并选择模型。原生多模态模型直接复用该模型的地址、密钥和协议，在对话中生成素材；不需要另建此处的独立端点。</p>
    <p className="hint">此处仅兼容已有独立服务、音频转写或特殊自定义接口；独立凭据不会自动复用文本Key。目录识别不代表生成可用，供应商能力仍未实测。</p>
    </div>
    {simplified && !advancedRequired && <button className="btn" type="button" aria-expanded={advanced}
      onClick={() => setShowAdvanced(value => !value)}>
      {advanced ? '收起专业设置' : '专业设置（域名、费用与参数限制）'}
    </button>}
    {simplified && advancedRequired && <p className="hint">该协议需要明确映射或能力限制，已展开专业设置，不会猜测请求格式。</p>}
    {!fixedEndpoint && <><div className="set-row"><label className="grow">从未验证预设开始<BoundedSelect aria-label="生成端点预设" onChange={event => choose(simplified ? freshPreset(GENERATION_PRESETS[Number(event.target.value)]) : GENERATION_PRESETS[Number(event.target.value)])} defaultValue={String(GENERATION_PRESETS.indexOf(initialPreset))}>{GENERATION_PRESETS.map((endpoint, index) => <option key={endpoint.id} value={index}>{endpoint.label} · 未验证</option>)}</BoundedSelect></label></div>
    <div className="set-row"><label className="grow">编辑已保存端点<BoundedSelect aria-label="已保存生成端点" value={endpoints.some(endpoint => endpoint.id === draft.id) ? draft.id : ''} onChange={event => { const endpoint = endpoints.find(entry => entry.id === event.target.value); if (endpoint) choose(endpoint); }}><option value="">新增配置</option>{endpoints.map(endpoint => <option key={endpoint.id} value={endpoint.id}>{endpoint.label}</option>)}</BoundedSelect></label></div></>}
    <div className="set-row generation-advanced"><label className="grow">端点 ID<input aria-label="生成端点ID" readOnly={fixedEndpoint} data-help="标识端点及独立凭据；1 至 64 位，以英文字母或数字开头，其余可用字母、数字、下划线、点或连字符。同 ID 保存会替换已有配置。" value={draft.id} onChange={event => change({ id: event.target.value })} /></label><label className="grow">名称<input aria-label="生成端点名称" value={draft.label} onChange={event => change({ label: event.target.value })} /></label></div>
    <div className="set-row"><label className="grow">种类<BoundedSelect aria-label="生成种类" data-help="选择图片、语音、音效、视频或转写用途；点击保存配置与密钥后生效。" value={draft.kind} onChange={event => {
      const kind = event.target.value as GenerationEndpointKind;
      const protocols = generationProtocols(kind);
      change({ kind, shape: protocols.some(entry => entry.shape === draft.shape) ? draft.shape : protocols[0].shape });
    }}>{KINDS.map(kind => <option key={kind}>{kind}</option>)}</BoundedSelect></label>
      <label className="grow">生成协议（独立于对话协议）<BoundedSelect aria-label="生成请求形态" data-help="按供应商文档主动选择生成协议；custom 需填写请求和响应映射。保存后生效，不会更改文本供应商协议或自动尝试其它付费接口。" value={draft.shape} onChange={event => change({ shape: event.target.value as GenerationShape })}>
        {generationProtocols(draft.kind).map(entry => <option key={entry.shape} value={entry.shape}>{entry.label}</option>)}
      </BoundedSelect></label></div>
    <GenerationProtocolPreview endpoint={{ ...draft, models: splitValues(modelsText) }} custom={custom} />
    {draft.kind === 'audio-transcription' && <>
      <p className="hint"><TipText label="ASR 配置说明" description="ASR 只返回转写文本，不生成音效。请启用一个端点并配置一个模型。直传仅用于已声明能力的 Chat Completions 模型和 mp3/wav，其余先转写。">转写说明</TipText></p>
      <p className="hint">音频原文件外发与费用每次单独确认，放手去做和许愿模式也不跳过。</p>
      <div className="set-row"><label className="grow">ASR 音频格式白名单<input aria-label="ASR音频格式" data-help="填写供应商支持的 mp3、wav、m4a、ogg 格式，用逗号分隔；自定义 ASR 启用前必须明确填写，点击保存配置与密钥后生效。" value={audioFormatsText} onChange={event => setAudioFormatsText(event.target.value)} placeholder="mp3, wav, m4a, ogg（自定义端点必须明确填写）" /></label></div>
      {draft.shape === 'custom' && <p className="hint"><TipText label="ASR 请求与响应映射" description="请求模板必须包含 $model 与 $audio_base64 或 $audio_data_url，可选 $mime/$format；响应用 encoding: text 和明确的 JSON 字段路径。不猜测供应商协议。">映射格式</TipText></p>}
    </>}
    <div className="set-row"><label className="grow">HTTPS 基础地址<input aria-label="生成端点地址" data-help="填写供应商的公开 HTTPS 基础地址，不带用户名、密码、查询参数或片段；点击保存配置与密钥后生效。连接探测使用当前草稿。" value={draft.baseUrl} onChange={event => change({ baseUrl: event.target.value })} /></label></div>
    <div className="set-row generation-advanced"><label className="grow">产物下载域名白名单（URL响应时必需，逗号分隔）<input aria-label="生成下载域名" data-help="按供应商文档填写产物 CDN 域名，逗号分隔，最多 16 项，不含协议或路径；保存后限制 URL 产物的下载来源。" value={downloadHostsText} onChange={event => setDownloadHostsText(event.target.value)} placeholder="请按供应商文档填写CDN域名，不填任意通配符" /></label></div>
    <div className="set-row"><label className="grow">模型（逗号分隔）<input aria-label="生成模型" readOnly={fixedEndpoint} data-help="填写供应商准确的模型 ID，用英文逗号、中文逗号或换行分隔；最多 64 项，启用前至少配置一项，点击保存配置与密钥后生效。" value={modelsText} onChange={event => setModelsText(event.target.value)} /></label></div>
    <div className="set-row generation-advanced"><label className="grow">尺寸白名单<input aria-label="生成尺寸" data-help="按供应商文档填写允许的尺寸，逗号分隔；格式须与请求形态匹配，点击保存配置与密钥后作为生成尺寸限制。" value={sizesText} onChange={event => setSizesText(event.target.value)} /></label><label className="grow">音色白名单<input aria-label="生成音色" data-help="填写供应商支持的音色 ID，逗号分隔；Qwen 语音须配置音色，点击保存配置与密钥后生效。" value={voicesText} onChange={event => setVoicesText(event.target.value)} /></label></div>
    <div className="set-row generation-advanced"><label className="grow">最长秒数<input aria-label="生成时长上限" data-help="限制音频或视频时长，单位为秒，须大于 0 且不超过 600；留空不配置此上限，供应商限制仍适用，保存后生效。" type="number" min="0.01" max="600" value={draft.limits?.maxSeconds ?? ''} onChange={event => change({ limits: { ...draft.limits, maxSeconds: event.target.value ? Number(event.target.value) : undefined } })} /></label><label className="grow">每批最多<input aria-label="生成批量上限" data-help="限制单次生成的素材数量，填写 1 至 24 的整数；点击保存配置与密钥后生效，批量请求仍须费用审批。" type="number" min="1" max="24" value={draft.limits?.maxBatch ?? 24} onChange={event => change({ limits: { ...draft.limits, maxBatch: Number(event.target.value) } })} /></label></div>
    <div className="set-row generation-advanced"><label className="grow">单价（空白为未知，不是免费）<input aria-label="生成单价" data-help="按所选币种和计价单位填写单价，范围为 0 至 10000；留空代表费用未知。保存后用于配置估算，不是供应商账单。" type="number" min="0" step="0.001" value={draft.pricing?.amount ?? ''} onChange={event => change({ pricing: event.target.value ? { currency: draft.pricing?.currency || 'CNY', unit: draft.pricing?.unit || 'artifact', amount: Number(event.target.value) } : undefined })} /></label><label>币种<BoundedSelect aria-label="生成币种" value={draft.pricing?.currency || 'CNY'} disabled={!draft.pricing} onChange={event => change({ pricing: { ...draft.pricing!, currency: event.target.value as 'CNY' | 'USD' } })}><option>CNY</option><option>USD</option></BoundedSelect></label><label>计价单位<BoundedSelect aria-label="生成计价单位" value={draft.pricing?.unit || 'artifact'} disabled={!draft.pricing} onChange={event => change({ pricing: { ...draft.pricing!, unit: event.target.value as 'artifact' | '1000-characters' | 'second' } })}><option value="artifact">每份素材</option><option value="1000-characters">每千字符</option><option value="second">每秒</option></BoundedSelect></label></div>
    <div className="set-row generation-advanced"><label className="grow">显式复用的文本供应商 ID（可空）<input aria-label="生成凭据引用" data-help="填写已配置文本供应商的 ID 以显式复用其凭据，留空使用独立 Key；保存后生效。填写引用时不能在此覆盖文本密钥。" value={draft.providerId || ''} onChange={event => change({ providerId: event.target.value || undefined })} /></label></div>
    <GenerationCredentialPicker key={`${draft.id}:${draft.shape}`} endpoint={draft}
      suggestedProviderId={suggestedProviderId}
      onChoose={patch => { change(patch); setKey(''); setMessage('已填入地址与凭据分组；请核对生成协议、模型并保存，不会自动启用或生成。'); }} />
    <p className="hint">只有确认该Key允许向上述地址发送、且开通了生成权限时才填写凭据引用。</p>
    <p className="hint"><TipText label="生成密钥保存说明" description="独立Key仅保存到系统凭据库，不进入设置JSON。">凭据存储说明</TipText></p>
    <div className="set-row"><label className="grow">独立 API Key<input aria-label="生成独立密钥" data-help="粘贴该生成端点的独立密钥，点击保存配置与密钥时写入系统凭据库；留空保留已有凭据。复用文本凭据时不可填写。" type="password" autoComplete="new-password" value={key} disabled={Boolean(draft.providerId)} onChange={event => setKey(event.target.value)} placeholder="空白保留系统已有凭据" /></label></div>
    {draft.shape === 'custom' && <div className="set-row"><label className="grow">显式请求/响应映射 JSON<textarea aria-label="自定义生成映射" data-help="填写包含 route、auth、body、output 的 JSON 对象；route 为同源相对路径，output 指定编码及字段路径。模板禁止填写密钥，保存时校验并生效。" rows={9} value={custom} onChange={event => setCustom(event.target.value)} placeholder={'{"route":"/images/generations","auth":"bearer","body":{"model":"$model","prompt":"$prompt"},"output":{"encoding":"base64","field":"data.0.b64_json"}}'} /></label></div>}
    {draft.kind === 'video' && draft.shape === 'custom' && <>
      <p className="hint"><TipText label="异步视频映射说明" description="异步视频可在映射中添加 polling：明确 taskIdField、route（如 /tasks/$task_id）、statusField、pending/succeeded/failed 状态数组、intervalMs 和 maxPolls。最终 output 从成功的轮询 JSON 取 base64 或 URL。">异步映射说明</TipText></p>
      <p className="hint">创建只提交一次；本地取消/超时不取消供应商任务，仍可能计费，不自动重试。</p>
    </>}
    {draft.shape === 'qwen-video' && <>
      <p className="hint"><TipText label="百炼视频配置说明" description="仅适配 wan2.6-t2v；请求必须明确720P/1080P尺寸和2至15秒整数时长。固定一次创建、最多9次同源查询、间隔15秒，总时限180秒。">视频配置说明</TipText></p>
      <p className="hint">请核对地域/工作空间端点及下载域名。超时不取消远端任务，可能继续计费。未真实验证，不代表其它万相/海螺/Veo已支持。</p>
    </>}
    {draft.shape === 'qwen-speech' && <>
      <p className="hint"><TipText label="百炼语音配置说明" description="Qwen3-TTS-Flash REST语音，非CosyVoice或音效。文本最多600字符，须配置音色，WAV输出。">语音配置说明</TipText></p>
      <p className="hint">只接受已授权域名的HTTPS产物；若返回HTTP将拒绝下载，不改写签名URL，已发请求仍可能计费。预设未真实验证。</p>
    </>}
    <div className="set-row"><label><input type="checkbox" checked={draft.enabled} onChange={event => change({ enabled: event.target.checked })} />启用此独立生成端点（仍须每次费用审批）</label></div>
    <div className="set-row generation-actions">{fixedEndpoint ? <><AutoSaveIndicator status={autoSave.status} error={autoSave.error} />
      {autoSave.status === 'error' && <button type="button" className="btn" onClick={() => void autoSave.retry()}>重试保存</button>}</>
      : <Tooltip label="保存生成配置" description="仅保存设置；独立密钥写入系统凭据库，不发起付费请求。"><button className="btn" type="button" disabled={busy} onClick={() => { void save(); }}>保存配置与密钥</button></Tooltip>}
      <Tooltip label="探测连接" description="只请求模型目录，不生成素材，不据此标记生成能力已验证。"><button className="btn" type="button" disabled={busy} onClick={() => { void probe(); }}>连接探测（不生成）</button></Tooltip>
      <Tooltip label="删除生成配置" description="删除当前端点配置，保留系统凭据和全部素材文件。"><button className="btn" type="button" disabled={busy || !endpoints.some(endpoint => endpoint.id === draft.id)} onClick={() => void remove()}>删除配置（保留凭据）</button></Tooltip></div>
    {message && <p role="status" className="hint">{message}</p>}
    <div className="generation-advanced"><GenerationHealthOverview providerId={draft.providerId || ''} /></div>
  </section>;
}
