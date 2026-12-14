import { useId } from 'react';
import type { PasteCandidates } from '../api/pasteConfig/extract';
import type { PasteSelection } from '../api/pasteConfig/resolve';
import { maskCredential } from '../api/pasteConfig/keyPatterns';
import { redactCredentialText } from '../api/credentialRedaction';

const protocolNames = { openai: 'OpenAI 兼容', responses: 'Responses', anthropic: 'Anthropic 兼容', gemini:'Gemini 原生' };

/** Values remain in the panel's memory; form values contain only candidate indices. */
export function PasteConfigChoices({ candidates, selection, onChange, disabled }: {
  candidates: PasteCandidates; selection: PasteSelection; onChange: (selection: PasteSelection) => void; disabled: boolean;
}) {
  const group = useId();
  const safeLabel = (text: string) => redactCredentialText(candidates.keys.reduce((value, key) => value.split(key).join(maskCredential(key)), text));
  const urlLabel = (value: string) => {
    try { const url = new URL(value); return safeLabel(url.origin + url.pathname); }
    catch { return '地址不完整，请重新粘贴'; }
  };
  const fields: Array<{ field: keyof PasteSelection; title: string; labels: string[] }> = [
    { field: 'key', title: '这次使用的密钥', labels: candidates.keys.map((key, i) => `密钥 ${i + 1}：${maskCredential(key)}`) },
    { field: 'url', title: '这次连接的地址', labels: candidates.urls.map(urlLabel) },
    { field: 'model', title: '优先测试的模型', labels: candidates.models.map(safeLabel) },
    { field: 'protocol', title: '连接方式', labels: candidates.protocols.map(value => protocolNames[value]) },
  ];
  return <div className="paste-config-selection" aria-label="选择这次连接的配置">
    <p>每项选一个，再点击“确认选择并连接”。只向选中的地址测试，请核对密钥属于这个地址。</p>
    {fields.filter(item => item.labels.length).map(({ field, title, labels }) => <fieldset key={field} disabled={disabled}>
      <legend>{title}</legend>
      {labels.length === 1 ? <p>{labels[0]}</p> : labels.map((label, index) => <label key={index}>
        <input type="radio" name={`${group}-${field}`} value={index} checked={selection[field] === index}
          onChange={() => onChange({ ...selection, [field]: index })} />
        <span>{label}</span>
      </label>)}
    </fieldset>)}
  </div>;
}
