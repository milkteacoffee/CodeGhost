import { useState } from 'react';
import { generationConnections, generationConnectionUrl } from '../api/generation/connections';
import type { GenerationEndpoint } from '../api/generation/types';
import { BoundedSelect } from './BoundedSelect';

export function GenerationCredentialPicker({ endpoint, suggestedProviderId, onChoose }: {
  endpoint: GenerationEndpoint; suggestedProviderId?: string; onChoose: (patch: Partial<GenerationEndpoint>) => void;
}) {
  const [selected, setSelected] = useState(suggestedProviderId || endpoint.providerId || '');
  const [confirmed, setConfirmed] = useState(false);
  const connections = generationConnections();
  const connection = connections.find(entry => entry.providerId === selected);
  let destination = '';
  let error = '';
  if (connection) {
    try { destination = generationConnectionUrl(connection.baseUrl, endpoint.shape, connection.insecureHttpOrigin); }
    catch { error = '该地址未通过安全检查，请先在模型设置确认连接。'; }
  }
  return <fieldset className="generation-credential-picker">
    <legend>引用已有供应商 / 密钥分组（可选）</legend>
    <label>选择密钥分组<BoundedSelect aria-label="选择生成密钥分组" value={selected}
      onChange={event => { setSelected(event.target.value); setConfirmed(false); }}>
      <option value="">不引用，使用独立密钥或手动引用</option>
      {connections.map(entry => <option key={entry.providerId} value={entry.providerId}>{entry.label}</option>)}
    </BoundedSelect></label>
    {!connections.length && <p className="hint">没有已保存的供应商连接；可在下方填写独立密钥。</p>}
    {connection && <><p className="hint">将引用：{connection.label}；目标地址：{destination || '不可用'}。仅填入配置，不读取或展示密钥，不发送请求。</p>
      <label><input aria-label="确认生成凭据授权" type="checkbox" checked={confirmed}
        onChange={event => setConfirmed(event.target.checked)} />我确认该分组开通了生成权限，并允许向上述地址发送凭据。模型及协议仍需单独核对。</label>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="btn" disabled={!confirmed || !destination} onClick={() => {
        onChoose({ providerId: connection.providerId, baseUrl: destination, insecureHttpOrigin: connection.insecureHttpOrigin }); setConfirmed(false);
      }}>确认引用地址与密钥分组</button></>}
  </fieldset>;
}
