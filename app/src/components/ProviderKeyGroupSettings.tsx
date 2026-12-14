import { SettingsDisclosure } from './SettingsDisclosure';
import { getKeyGroupName, listRelayGroupIds, MAX_KEY_GROUP_NAME_LENGTH } from '../api/providerKeyGroups';
import { BoundedSelect } from './BoundedSelect';
import './provider-key-groups.css';

interface ProviderKeyGroupSettingsProps {
  providerId: string;
  groupName: string;
  disabled: boolean;
  onNameChange: (value: string) => void;
  onSelect: (providerId: string) => void;
  onAdd: () => void;
  onDelete: () => void;
}

export function ProviderKeyGroupSettings(props: ProviderKeyGroupSettingsProps) {
  const groups = listRelayGroupIds(props.providerId);
  return <section className="mm-key-groups" aria-label="供应商密钥分组">
    <div className="mm-key-group-heading">
      <label htmlFor="provider-key-group">密钥分组</label>
      <span>{groups.length} 个密钥分组</span>
    </div>
    <div className="field">
      <div className="mm-key-group-actions">
        <BoundedSelect id="provider-key-group" aria-label="密钥分组" value={props.providerId}
          disabled={props.disabled} onChange={event => props.onSelect(event.target.value)}>
          {groups.map(id => <option value={id} key={id}>{getKeyGroupName(id)}</option>)}
        </BoundedSelect>
        <button type="button" className="btn" aria-label="新增密钥分组" disabled={props.disabled}
          onClick={props.onAdd}>新增密钥</button>
      </div>
    </div>
    <SettingsDisclosure className="mm-key-group-options" key={props.providerId} label="管理此分组">
    <div className="field">
      <label htmlFor="provider-key-group-name">分组名称</label>
      <input id="provider-key-group-name" aria-label="分组名称" value={props.groupName}
        disabled={props.disabled} maxLength={MAX_KEY_GROUP_NAME_LENGTH}
        onChange={event => props.onNameChange(event.target.value)} placeholder="例如：标准组、Claude 高倍率组" />
    </div>
    <p className="hint">各组独立保存密钥、模型与价格，共用供应商地址。不自动换组；价格为本地估算。</p>
    {props.providerId.startsWith('oneapi-') && groups[0] !== props.providerId &&
      <button type="button" className="btn danger" disabled={props.disabled} onClick={props.onDelete}>
        删除当前密钥分组
      </button>}
    </SettingsDisclosure>
  </section>;
}
