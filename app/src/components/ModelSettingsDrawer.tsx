import { buildModelEndpoint, getPricing } from '../api/providerConfig';
import { toApiModelName } from '../api/modelApiName';
import { configuredModelOutputType } from '../api/modelOutputTypes';
import { ModelCachePolicyEditor } from './ModelCachePolicyEditor';
import {GeminiCacheManager} from './GeminiCacheManager';
import {geminiTextCacheEndpoint} from '../api/geminiCacheRoutes';
import { useState, type ReactNode, type Ref } from 'react';
import type { ModelCapabilities, ModelProtocol } from '../api/providerConfig';
import type { PowerLevel } from '../data/types';
import type { ModelGenerationDraft } from '../api/modelGenerationConfig';
import type { GenerationEndpoint } from '../api/generation/types';
import { modelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { modelOutputProfile } from '../api/modelOutput';
import { reasoningCapability } from '../api/modelReasoning';
import { MAX_MODEL_OUTPUT_TOKENS } from '../api/modelRequestBudget';
import { ModelFormDialog } from './ModelFormDialog';
import { SettingsDisclosure } from './SettingsDisclosure';
import { ContextWindowInput } from './ContextWindowInput';
import { ReasoningProfileField } from './ModelCapabilitySettings';
import { ModelGenerationSettings } from './ModelGenerationSettings';
import { GenerationSettings } from './GenerationSettings';
import { BoundedSelect } from './BoundedSelect';
import './model-settings-drawer.css';
import { PromptEnhancementModelChoice } from './PromptEnhancementSettings';
import { useAutoSave, type SaveLeaveGuard } from './useAutoSave';

/** 弹窗只编辑指定供应商下的一个模型，保存仍交给连接页的串行自动保存队列。 */
export function ModelSettingsDrawer(props: {
  providerId: string; providerName: string; model: string; protocol: ModelProtocol; baseUrl: string;
  insecureHttpOrigin?: string; capabilities: Record<string, ModelCapabilities>; catalog: Record<string, ModelCapabilities>;
  endpoints: GenerationEndpoint[]; generation: Record<string, ModelGenerationDraft>; status?: ReactNode;
  onCapabilitiesChange: (value: Record<string, ModelCapabilities>) => void;
  onGenerationChange: (value: Record<string, ModelGenerationDraft>) => void; onClose: () => void;
  reasoningRef?: Ref<HTMLButtonElement>; focusReasoning?: boolean; local?: boolean; disabled?: boolean;
  onBeforeLeave?: SaveLeaveGuard;
}) {
  const { model, capabilities, catalog } = props;
  const saveBoundary = useAutoSave(undefined, props.onBeforeLeave);
  const declaration = capabilities[model] ?? {};
  const metadata = catalog[model] ?? {};
  const [initial] = useState(() => ({ declaration: { ...declaration }, generation: { ...props.generation } }));
  const profile = modelOutputProfile(props.providerId, model, { capabilities, catalog, endpoints: props.endpoints });
  const presentation = modelCapabilityPresentation(model, declaration, metadata, profile);
  const reasoning = reasoningCapability(model, props.protocol, declaration.reasoning ?? metadata.reasoning);
  const textCache=props.protocol==='gemini'?geminiTextCacheEndpoint(props.providerId):undefined;
  const savedTextCache=textCache&&textCache.enabled&&textCache.models.includes(toApiModelName(props.providerId,model))
    &&textCache.baseUrl+'/models'===buildModelEndpoint(props.baseUrl,props.protocol,props.insecureHttpOrigin)?textCache:undefined;
  const patch = (value: ModelCapabilities) => props.onCapabilitiesChange({
    ...capabilities, [model]: { ...declaration, ...value },
  });
  const bound = props.endpoints.filter(endpoint => !endpoint.managedByModel
    && endpoint.providerId === props.providerId && endpoint.models.includes(model));
  const close = () => { void saveBoundary.flush().then(saved => { if (saved) props.onClose(); }); };
  const reset = () => {
    props.onCapabilitiesChange({ ...capabilities, [model]: initial.declaration });
    props.onGenerationChange(initial.generation);
  };
  return <ModelFormDialog title={model} description={props.providerName + ' · 模型设置'} onClose={close}
    footer={<><button type="button" className="btn ghost" disabled={props.disabled} onClick={reset}>重置表单</button>
      <span className="model-form-save-status">{props.status}</span><button type="button" className="btn primary" onClick={close}>保存并关闭</button></>}>
    <div className="model-settings-drawer">
      <fieldset disabled={props.disabled}>
        <section aria-label="基础配置"><h3>基础配置</h3>
          <label>模型 ID<input value={model} readOnly /></label>
          <div className="model-drawer-grid">
            <label>上下文窗口<ContextWindowInput label={`${model} 上下文窗口`} value={declaration.contextTokens}
              effectiveTokens={presentation.contextTokens} onChange={contextTokens => patch({ contextTokens })} /></label>
            <label>最大输出 Token<input aria-label="单次输出上限" type="number" min={1} max={MAX_MODEL_OUTPUT_TOKENS}
              value={declaration.maxOutputTokens ?? ''} placeholder="自动"
              onChange={event => patch({ maxOutputTokens: event.target.value === '' ? undefined : Number(event.target.value) })} /></label>
          </div>
        </section>
        <SettingsDisclosure label="高级配置" defaultOpen={props.focusReasoning}>
        <section aria-label="输入能力"><h3>输入能力</h3>
          <div className="model-drawer-grid">
            <label>输入模态<BoundedSelect aria-label={`${model} 图片输入`}
              value={declaration.vision === undefined ? '' : String(declaration.vision)}
              onChange={event => patch({ vision: event.target.value === '' ? undefined : event.target.value === 'true' })}>
              <option value="">自动识别</option><option value="false">纯文本</option><option value="true">文本与图片</option>
            </BoundedSelect></label>
          </div>
          <SettingsDisclosure label="其他输入与工具能力">
            {(['audioInput', 'tools', 'flash'] as const).map(key => <label key={key}>
              {key === 'audioInput' ? '直接接收音频' : key === 'tools' ? '工具调用' : '快速响应'}
              <BoundedSelect aria-label={`${model} ${key}`} value={declaration[key] === undefined ? '' : String(declaration[key])}
                onChange={event => patch({ [key]: event.target.value === '' ? undefined : event.target.value === 'true' })}>
                <option value="">自动识别</option><option value="true">支持</option><option value="false">不支持</option>
              </BoundedSelect>
            </label>)}
          </SettingsDisclosure>
        </section>
        <section aria-label="思考与推理"><h3>思考与推理</h3>
          <ReasoningProfileField model={model} protocol={props.protocol} value={declaration.reasoning}
            catalog={metadata.reasoning} controlRef={props.reasoningRef} initialFocus={props.focusReasoning}
            onChange={value => patch({ reasoning: value, reasoningLevel: undefined })} />
          {reasoning.kind === 'effort' && <label>默认思考强度
            <BoundedSelect aria-label="默认思考强度" value={declaration.reasoningLevel ?? ''}
              onChange={event => patch({ reasoningLevel: event.target.value ? event.target.value as PowerLevel : undefined })}>
              <option value="">自动 · {reasoning.defaultLevel}</option>
              {reasoning.levels.map(level => <option key={level} value={level}>{level}</option>)}
            </BoundedSelect>
          </label>}
          <SettingsDisclosure label="思考预算（可选）">
            <label>{props.protocol==='gemini'?'Gemini 原生思考预算':'Claude 扩展思考预算'}<input aria-label={props.protocol==='gemini'?'Gemini 原生思考预算':'Claude 扩展思考预算'} type="number" min={1024}
              max={MAX_MODEL_OUTPUT_TOKENS} value={declaration.thinkingBudgetTokens ?? ''} placeholder="自动"
              onChange={event => patch({ thinkingBudgetTokens: event.target.value === '' ? undefined : Number(event.target.value) })} /></label>
          </SettingsDisclosure>
        </section>
        {!props.local && configuredModelOutputType(model,declaration,metadata)==='text' && <ModelCachePolicyEditor
          route={{providerId:props.providerId,apiModel:toApiModelName(props.providerId,model),protocol:props.protocol,endpoint:buildModelEndpoint(props.baseUrl,props.protocol,props.insecureHttpOrigin)}}
          pricing={getPricing(props.providerId,model)??{}} value={declaration.cachePolicy} onChange={cachePolicy=>patch({cachePolicy})}/>}
        {!props.local&&props.protocol==='gemini'&&configuredModelOutputType(model,declaration,metadata)==='text'&&(savedTextCache
          ? <GeminiCacheManager endpoint={savedTextCache} model={toApiModelName(props.providerId,model)}/>
          : <p className="hint">显式文本缓存需先保存当前Google原生连接和模型。</p>)}
        {!props.local && <section aria-label="多模态输出"><h3>多模态输出</h3>
          <ModelGenerationSettings providerId={props.providerId} models={[model]} fixedModel={model} advanced
            baseUrl={props.baseUrl} insecureHttpOrigin={props.insecureHttpOrigin} capabilities={capabilities} catalog={catalog}
            endpoints={props.endpoints} value={props.generation} onChange={props.onGenerationChange}
            onCapabilitiesChange={props.onCapabilitiesChange} />
        </section>}
        {bound.length > 0 && <SettingsDisclosure label="此模型的已保存接口">
          {bound.map(endpoint => <SettingsDisclosure key={endpoint.id}
            label={endpoint.kind === 'audio-transcription' ? '音频转文字 · ' + endpoint.label : endpoint.label}>
            <GenerationSettings initialEndpoint={endpoint} simplified fixedEndpoint onBeforeLeave={guard => {
              saveBoundary.register(endpoint.id, guard);
            }} />
          </SettingsDisclosure>)}
        </SettingsDisclosure>}
        <PromptEnhancementModelChoice providerId={props.providerId} model={model}
          onBeforeLeave={guard => saveBoundary.register('enhancement', guard)} />
        </SettingsDisclosure>
      </fieldset>
    </div>
  </ModelFormDialog>;
}
