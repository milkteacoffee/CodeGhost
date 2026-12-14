import { useState } from 'react';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfig';
import { flushPersistentKv } from '../api/persistentKv';
import type { ModelOutputType } from '../api/modelOutputTypes';
import { parsePricingDraft } from '../api/modelPricing';
import { PRICING_FIELDS, toPricingDraft, type PricingDraft } from '../api/modelPricing';
import { BoundedSelect } from './BoundedSelect';
import { Tooltip } from './Tooltip';
import { HelpDetails } from './HelpDetails';

const LABELS = {
  inputPerMillion: '输入价 / 1M tokens（¥）',
  outputPerMillion: '输出价 / 1M tokens（¥）',
  cacheWritePerMillion: '缓存写入价 / 1M tokens（¥）',
  cacheReadPerMillion: '缓存读取（命中）价 / 1M tokens（¥）',
  multiplier: '模型倍率',
};

export function ModelPricingSettings({ models, defaultModel, value, onChange, providerId, outputType, onSaved, autoSave = false }: {
  models: string[];
  defaultModel: string;
  value: Record<string, PricingDraft>;
  onChange: (value: Record<string, PricingDraft>) => void;
  providerId?: string;
  outputType?: (model: string) => ModelOutputType;
  onSaved?: (model: string, draft: PricingDraft) => void;
  autoSave?: boolean;
}) {
  const [chosen, setChosen] = useState('');
  const [savedChosen, setSavedChosen] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const saved = Object.keys(providerId ? getProviderOverride(providerId).pricing ?? {} : {});
  const availableModels = [...new Set([...models, ...saved])];
  const model = availableModels.includes(chosen) ? chosen : models.includes(defaultModel) ? defaultModel : availableModels[0] ?? '';
  const draft = value[model] ?? toPricingDraft(providerId ? getProviderOverride(providerId).pricing?.[model] : undefined);
  const media = outputType?.(model) !== undefined && outputType(model) !== 'text';
  const update = (patch: Partial<PricingDraft>) => { setMessage(''); onChange({ ...value, [model]: { ...draft, ...patch } }); };
  const save = async () => {
    if (!providerId || !model || saving) return;
    setSaving(true); setMessage('');
    try {
      const price = parsePricingDraft(media ? { ...draft, mediaAmount: draft.mediaAmount ?? '' } : draft);
      const pricing = { ...getProviderOverride(providerId).pricing };
      if (price) pricing[model] = price; else delete pricing[model];
      saveProviderOverride(providerId, { pricing });
      await flushPersistentKv();
      setSavedChosen(price ? model : '');
      setMessage(price ? model + ' 的价格与倍率已保存' : model + ' 的定价已移除');
      onSaved?.(model, media ? { ...draft, mediaAmount: draft.mediaAmount ?? '' } : draft);
    } catch (error) { setMessage(error instanceof Error ? error.message : '模型定价保存失败'); }
    finally { setSaving(false); }
  };
  return <section aria-label="模型价格与倍率">
    <div className="field"><label htmlFor="saved-pricing-model">已保存价格的模型（{saved.length}）</label>
      <BoundedSelect id="saved-pricing-model" value={saved.includes(savedChosen) ? savedChosen : ''} onChange={event => {
        const name = event.target.value; setSavedChosen(name); setChosen(name); setMessage('');
      }}><option value="">选择已配置模型查看</option>{saved.map(name => <option key={name} value={name}>{name}</option>)}</BoundedSelect>
    </div>
    <div className="field">
      <label htmlFor="pricing-model">计价模型</label>
      <BoundedSelect id="pricing-model" value={model} onChange={event => { setChosen(event.target.value); setSavedChosen(saved.includes(event.target.value) ? event.target.value : ''); setMessage(''); }} disabled={!model}>
        {!model && <option value="">请先选择模型</option>}
        {availableModels.map(item => <option key={item} value={item}>{item}{saved.includes(item) ? ' · 已配置价格' : ''}</option>)}
      </BoundedSelect>
    </div>
    <div className="mm-tuning-grid">
      <div className="field"><label htmlFor="pricing-billing-mode">计费方式（不会叠加收费）</label><BoundedSelect id="pricing-billing-mode" value={draft.billingMode ?? (media ? 'media' : 'tokens')} onChange={event => update({ billingMode: event.target.value as PricingDraft['billingMode'] })}><option value="tokens">按量 · 输入 / 输出 Token</option><option value="request">按次 · 每次请求</option><option value="media">按量 · 素材 / 时长 / 字符</option></BoundedSelect></div>
      <div className="field"><label htmlFor="pricing-request-price">按次单价（¥ / 请求）</label><input id="pricing-request-price" inputMode="decimal" value={draft.requestPrice ?? ''} placeholder="未知可留空" onChange={event => update({ requestPrice: event.target.value })} /></div>
      {PRICING_FIELDS.map(key => <div className="field" key={key}>
        <label htmlFor={`pricing-${key}`}>{LABELS[key]}</label>
        <input id={`pricing-${key}`} inputMode="decimal" value={draft[key]} disabled={!model}
          placeholder={key === 'multiplier' ? '默认 1' : key.startsWith('cache') ? '留空按输入价估算' : '未知可留空'}
          onChange={event => update({ [key]: event.target.value })} />
      </div>)}
      {<>
        <div className="field"><label htmlFor="pricing-media-amount">媒体单价</label><input id="pricing-media-amount" inputMode="decimal" value={draft.mediaAmount ?? ''} placeholder="未知可留空" onChange={event => update({ mediaAmount: event.target.value })} /></div>
        <div className="field"><label htmlFor="pricing-media-unit">媒体计费单位</label><BoundedSelect id="pricing-media-unit" value={draft.mediaUnit ?? 'artifact'} onChange={event => update({ mediaUnit: event.target.value as PricingDraft['mediaUnit'] })}>
          <option value="artifact">每张图片 / 每个素材</option><option value="second">每秒</option><option value="1000-characters">每千字符（语音提示词）</option>
        </BoundedSelect></div>
        <div className="field"><label htmlFor="pricing-media-currency">媒体计费币种</label><BoundedSelect id="pricing-media-currency" value={draft.mediaCurrency ?? 'CNY'} onChange={event => update({ mediaCurrency: event.target.value as PricingDraft['mediaCurrency'] })}><option value="CNY">人民币 CNY</option><option value="USD">美元 USD（单独展示，不混入人民币预算）</option></BoundedSelect></div>
      </>}
    </div>
    {providerId && !autoSave && <Tooltip label="保存此模型价格" description="只保存当前模型的价格和倍率，不覆盖其他模型，也不会发送付费请求。"><button type="button" className="btn" disabled={!model || saving} onClick={() => void save()}>{saving ? '保存中…' : '保存此模型价格'}</button></Tooltip>}
    {message && <p role="status">{message}</p>}
    <p className="hint">价格仅用于本地估算，以供应商账单为准；缺少用量不代表免费。</p><HelpDetails label="价格计算规则"><p>所有类型的模型都可配置输入、输出、缓存写入、缓存读取和倍率。缓存不再重复计入普通输入。仅按选中的计费方式计算，不叠加按次与按量价格。Token 按量须由接口返回用量；未返回时金额保持未知，不能当成零费用。缓存价留空按输入价估算并标记预估；倍率默认 1。失败或取消不伪造扣费，实际以供应商账单为准。</p></HelpDetails>
  </section>;
}
