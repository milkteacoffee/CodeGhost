import { SettingsDisclosure } from './SettingsDisclosure';
import { useState, type ReactNode } from 'react';
import type { ModelCapabilities } from '../api/providerConfig';
import { modelOutputProfile } from '../api/modelOutput';
import { MODEL_OUTPUT_LABELS, MODEL_OUTPUT_TYPES, type ModelOutputType } from '../api/modelOutputTypes';
import { modelGenerationDraft, type ModelGenerationDraft } from '../api/modelGenerationConfig';
import { generationProtocols, generationRequestPreview } from '../api/generation/protocols';
import type { GenerationEndpoint, GenerationShape } from '../api/generation/types';
import { BoundedSelect } from './BoundedSelect';
import { Button } from './ui/Button';

export function ModelGenerationSettings({ providerId, models, fixedModel, baseUrl, insecureHttpOrigin, capabilities, catalog, endpoints, value, onChange, onCapabilitiesChange, textProtocol, advanced = false }: {
  providerId: string; models: string[]; baseUrl: string; insecureHttpOrigin?: string; advanced?: boolean;
  fixedModel?: string;
  capabilities: Record<string, ModelCapabilities>; catalog: Record<string, ModelCapabilities>;
  endpoints: GenerationEndpoint[]; value: Record<string, ModelGenerationDraft>;
  onChange: (value: Record<string, ModelGenerationDraft>) => void;
  onCapabilitiesChange: (value: Record<string, ModelCapabilities>) => void;
  textProtocol?: ReactNode;
}) {
  const [chosen, setChosen] = useState('');
  const [resetModel, setResetModel] = useState('');
  const model = fixedModel ?? (models.includes(chosen) ? chosen : models[0] ?? '');
  const profile = modelOutputProfile(providerId, model, { capabilities, catalog, endpoints });
  let draft: ModelGenerationDraft | undefined;
  let error = '';
  try { if (model && profile.types.length === 1 && profile.type !== 'text') draft = value[model] ?? modelGenerationDraft(providerId, model, profile.type, baseUrl, endpoints, insecureHttpOrigin); }
  catch (failure) { error = failure instanceof Error ? failure.message : '生成协议读取失败'; }
  const update = (patch: Partial<GenerationEndpoint>, extra: Partial<ModelGenerationDraft> = {}) => {
    if (draft) onChange({ ...value, [model]: { ...draft, ...extra, endpoint: { ...draft.endpoint, ...patch } } });
  };
  const changeOutput = (type: ModelOutputType, checked: boolean) => {
    setResetModel('');
    const types = MODEL_OUTPUT_TYPES.filter(item => item === type ? checked : profile.types.includes(item));
    onCapabilitiesChange({ ...capabilities, [model]: { ...capabilities[model], outputType: undefined,
      outputTypes: types.length ? types : undefined } });
    const next = { ...value }; delete next[model]; onChange(next);
  };
  let preview = '';
  try { if (draft) preview = generationRequestPreview({ ...draft.endpoint,
    custom: draft.endpoint.shape === 'custom' && draft.custom.trim() ? JSON.parse(draft.custom) : undefined }); }
  catch (failure) { preview = failure instanceof Error ? failure.message : '请核对协议配置'; }
  return <section className="model-generation-settings" aria-label="模型接口与协议">
    {!fixedModel && <><h3>模型能力</h3>
    <p className="hint">多模态共用此连接。自动识别不准确时，可在这里修正。</p></>}
    {!fixedModel && <div className="field"><label htmlFor="output-model">配置模型</label>
      <BoundedSelect id="output-model" value={model} disabled={!model} onChange={event => setChosen(event.target.value)}>
        {!model && <option value="">请先选择模型</option>}
        {models.map(item => <option key={item} value={item}>{item} · {modelOutputProfile(providerId, item, { capabilities, catalog, endpoints }).label}</option>)}
      </BoundedSelect></div>}
    {model && !fixedModel && <div className="field">
      <output aria-label="模型输出能力">{profile.label}</output>
      <p className="hint">{profile.source === 'declared' ? '用户或目录声明' : profile.source === 'endpoint' ? '已有兼容协议' : profile.source === 'known' ? '名称推断，可在高级配置修正' : '目录未声明，暂按文本，可在高级配置修正'}。识别不代表权限已实测；看图不等于画图。</p>
    </div>}
    {textProtocol}
    {advanced && model && <fieldset className="model-output-capabilities"><legend>输出能力（可多选）</legend>
      {MODEL_OUTPUT_TYPES.map(type => <label key={type}><input type="checkbox" checked={profile.types.includes(type)}
        onChange={event => changeOutput(type, event.target.checked)} />{MODEL_OUTPUT_LABELS[type]}</label>)}
      <Button type="button" variant="secondary" onClick={() => {
        onCapabilitiesChange({ ...capabilities, [model]: { ...capabilities[model], outputType: undefined, outputTypes: undefined } });
        const next = { ...value }; delete next[model]; onChange(next);
        setResetModel(model);
      }}>恢复自动识别</Button>
      {resetModel === model && <p className="hint" role="status">已恢复自动识别，当前为{profile.label}，更改自动保存。</p>}
      <p className="hint">按接口实际能力选择，更改自动保存。</p>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
    {draft && advanced && <SettingsDisclosure label="专用生成模型的协议覆盖（高级，可选）">
      <div className="field"><label htmlFor="model-generation-shape">生成协议</label>
        <BoundedSelect id="model-generation-shape" value={draft.endpoint.shape} onChange={event => {
          const shape = event.target.value as GenerationShape;
          update({ shape, custom: undefined, enabled: shape !== 'custom' }, { custom: '' });
        }}>{generationProtocols(draft.endpoint.kind).map(protocol => <option key={protocol.shape} value={protocol.shape}>{protocol.label}</option>)}</BoundedSelect>
      </div>
      <p className="hint">沿用当前供应商密钥，更改自动保存。</p>
      <div className="field"><label htmlFor="model-generation-url">生成 Base URL</label>
        <input id="model-generation-url" value={draft.endpoint.baseUrl} onChange={event => update({ baseUrl: event.target.value }, { automaticUrl: false })} />
        <output className="mm-endpoint" aria-label="模型生成请求地址">{preview}</output>
      </div>
      {draft.endpoint.shape === 'custom' && <div className="field"><label htmlFor="model-generation-custom">自定义请求与响应映射 JSON</label>
        <textarea id="model-generation-custom" rows={8} value={draft.custom} placeholder='{"route":"/generate","auth":"bearer","body":{"model":"$model","prompt":"$prompt"},"output":{"encoding":"url","field":"data.0.url"}}'
          onChange={event => update({}, { custom: event.target.value })} />
        <p className="hint">未知视频或音效接口不猜测协议。请按供应商文档填写映射，再启用；支持 $model、$prompt 和已支持的媒体参数，禁止把密钥写进模板。</p>
      </div>}
      <SettingsDisclosure label="生成参数（可选）">
        <div className="field"><label htmlFor="model-generation-sizes">支持尺寸（逗号分隔）</label><input id="model-generation-sizes" value={draft.endpoint.limits?.sizes?.join(', ') ?? ''}
          onChange={event => update({ limits: { ...draft!.endpoint.limits, sizes: split(event.target.value) } })} /></div>
        <div className="field"><label htmlFor="model-generation-voices">音色（逗号分隔）</label><input id="model-generation-voices" value={draft.endpoint.limits?.voices?.join(', ') ?? ''}
          onChange={event => update({ limits: { ...draft!.endpoint.limits, voices: split(event.target.value) } })} /></div>
        <div className="field"><label htmlFor="model-generation-seconds">最长时长（秒）</label><input id="model-generation-seconds" type="number" min={1} value={draft.endpoint.limits?.maxSeconds ?? ''}
          onChange={event => update({ limits: { ...draft!.endpoint.limits, maxSeconds: event.target.value ? Number(event.target.value) : undefined } })} /></div>
        <div className="field"><label htmlFor="model-generation-hosts">产物下载域名白名单（逗号分隔）</label><input id="model-generation-hosts" value={draft.endpoint.downloadHosts?.join(', ') ?? ''}
          onChange={event => update({ downloadHosts: split(event.target.value) })} /></div>
      </SettingsDisclosure>
      <label className="model-generation-enabled"><input type="checkbox" checked={draft.endpoint.enabled} onChange={event => update({ enabled: event.target.checked })} />启用此模型的生成协议</label>
    </SettingsDisclosure>}
  </section>;
}

function split(text: string) { return text.split(/[,，]/).map(value => value.trim()).filter(Boolean); }
