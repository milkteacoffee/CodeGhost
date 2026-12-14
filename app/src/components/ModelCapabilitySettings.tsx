import { SettingsDisclosure } from './SettingsDisclosure';
import { useState, type Ref } from 'react';
import type { ModelCapabilities, ModelProtocol } from '../api/providerConfig';
import { TipText, Tooltip } from './Tooltip';
import { BoundedSelect } from './BoundedSelect';
import { REASONING_PROFILES, isReasoningProfile, inferReasoningProfile, reasoningCapability, type ReasoningProfile } from '../api/modelReasoning';
import { MAX_MODEL_OUTPUT_TOKENS } from '../api/modelRequestBudget';
import { ContextWindowInput } from './ContextWindowInput';

export function ReasoningProfileField({ model, value, catalog, protocol, controlRef, initialFocus, onChange }: {
  model: string;
  value?: ReasoningProfile;
  catalog?: ReasoningProfile;
  protocol?: ModelProtocol;
  controlRef?: Ref<HTMLButtonElement>;
  initialFocus?: boolean;
  onChange: (value: ReasoningProfile | undefined) => void;
}) {
  const inferred = catalog ?? inferReasoningProfile(model);
  const effective = value ?? inferred;
  const compatible = (profile: ReasoningProfile) => !protocol || reasoningCapability(model, protocol, profile).kind !== 'unknown';
  return <div className="field">
    <label htmlFor="capability-reasoning">思考档位协议</label>
    <BoundedSelect id="capability-reasoning" ref={controlRef} data-dialog-initial={initialFocus || undefined} value={value ?? ''}
      onChange={event => onChange(isReasoningProfile(event.target.value) ? event.target.value : undefined)}>
      <option value="">自动识别</option>
      {(Object.keys(REASONING_PROFILES) as ReasoningProfile[]).filter(key => key === value || compatible(key))
        .map(key => <option key={key} value={key} disabled={!compatible(key)}>{REASONING_PROFILES[key]}</option>)}
    </BoundedSelect>
    <div className="hint">
      {effective && !compatible(effective) ? '当前思考声明与连接协议不匹配 · '
        : !value ? (effective ? REASONING_PROFILES[effective] : '跟随模型默认') + ' · ' : ''}
      <TipText label="思考协议说明" description="按供应商文档选择支持的思考协议和档位。保存配置后，可在对话的模型菜单切换强度。">选择说明</TipText>
    </div>
  </div>;
}

export function ModelCapabilitySettings({ models, value, catalog, onChange, showReasoning = true }: {
  models: string[];
  providerId?: string;
  value: Record<string, ModelCapabilities>;
  catalog: Record<string, ModelCapabilities>;
  onChange: (value: Record<string, ModelCapabilities>) => void;
  showReasoning?: boolean;
}) {
  const [chosen, setChosen] = useState('');
  const model = models.includes(chosen) ? chosen : models[0] ?? '';
  const declaration = value[model] ?? {};
  const metadata = catalog[model] ?? {};
  const update = (patch: ModelCapabilities) => onChange({ ...value, [model]: { ...declaration, ...patch } });
  return <SettingsDisclosure className="mm-tuning" label="模型能做什么">

    <p className="hint">更改自动保存，下一次请求生效。留空时自动识别。</p>
    <div className="field"><label htmlFor="capability-model">编辑模型</label>
      <BoundedSelect id="capability-model" value={model} onChange={event => setChosen(event.target.value)} disabled={!model}>
        {!model && <option value="">请先选择模型</option>}
        {models.map(item => <option key={item} value={item}>{item}</option>)}
      </BoundedSelect>
    </div>
    {model && <>
      {showReasoning && <ReasoningProfileField model={model} value={declaration.reasoning}
        catalog={metadata.reasoning} onChange={reasoning => update({ reasoning })} />}
      {(['vision', 'tools', 'audioInput'] as const).map(key => <div className="field" key={key}>
        <label htmlFor={`capability-${key}`}>{key === 'vision' ? '接收图片' : key === 'audioInput' ? '直接接收录音（MP3/WAV）' : '使用工具'}</label>
        <BoundedSelect id={`capability-${key}`} value={declaration[key] === undefined ? '' : String(declaration[key])}
          onChange={event => update({ [key]: event.target.value === '' ? undefined : event.target.value === 'true' })}>
          <option value="">按默认方式处理</option><option value="true">支持</option><option value="false">不支持</option>
        </BoundedSelect>
        <div className="hint">模型信息：{metadata[key] === undefined ? '未说明' : metadata[key] ? '支持' : '不支持'}；{key === 'audioInput' ? '模型和当前连接都确认支持后，才直接发送录音；否则先确认，再转成文字。' : '只有明确不支持时，才会排除该模型。'}</div>
      </div>)}
      <div className="field"><label htmlFor="capability-context">一次最多读取多少内容</label>
        <ContextWindowInput id="capability-context" label="上下文窗口" value={declaration.contextTokens} effectiveTokens={metadata.contextTokens}
          onChange={contextTokens => update({ contextTokens })} />
        <div className="hint">输入 Token 数设置单次上限；Token 是模型计算文字用量的单位，不等于普通字数。留空按模型信息处理，不明确时不猜上限。</div>
      </div>
      {(['maxOutputTokens', 'thinkingBudgetTokens'] as const).map(key => <div className="field" key={key}>
        <label htmlFor={'capability-' + key}>{key === 'maxOutputTokens' ? '单次输出上限（可选）' : '旧版Claude思考预算（可选）'}</label>
        <input id={'capability-' + key} type="number" min={key === 'thinkingBudgetTokens' ? 1024 : 1}
          max={MAX_MODEL_OUTPUT_TOKENS} step={1} value={declaration[key] ?? ''}
          placeholder={metadata[key] ? '模型信息：' + metadata[key] : '留空自动配置'}
          onChange={event => update({ [key]: event.target.value === '' ? undefined : Number(event.target.value) })} />
        <div className="hint">{key === 'maxOutputTokens'
          ? '留空按模型和思考档位配置。显式上限也参与费用预约；预算不足不会绕过限额。请以当前上游接口支持的值为准。'
          : '仅用于预算式扩展思考，至少1024且小于本次输出上限。留空随输出预算调整；自适应思考模型使用原生档位。'}</div>
      </div>)}
      <Tooltip label="恢复默认设置" description="清除此模型的手动设置，重新按现有信息处理；随厂商设置保存。" placement="top">
        <button type="button" className="btn" onClick={() => onChange({ ...value, [model]: declaration.outputType ? { outputType: declaration.outputType } : {} })}>恢复默认设置</button>
      </Tooltip>
    </>}
  </SettingsDisclosure>;
}
