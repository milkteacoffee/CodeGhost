import { CONNECTOR_CATEGORY_LABELS, CONNECTOR_PRESETS, installedConnectorIds } from '../api/connectorCatalog';
import type { McpServerConfig } from '../api/agentSettings';
import { SettingsDisclosure } from './SettingsDisclosure';
import { Button } from './ui/Button';

/** 预设只物化停用配置，真正连接沿用用户显式授权。 */
export function McpConnectorCatalog({ servers, onAdd }: { servers: McpServerConfig[]; onAdd: (id: string) => void }) {
  const installed = installedConnectorIds(servers);
  return <SettingsDisclosure label="连接器目录" icon="i-library" defaultOpen>
    {Array.from(new Set(CONNECTOR_PRESETS.map(preset => preset.category))).map(category => <div className="preset-category" key={category}>
      <h3 className="preset-category-label">{CONNECTOR_CATEGORY_LABELS[category]}</h3>
      {CONNECTOR_PRESETS.filter(preset => preset.category === category).map(preset => <div className="setting-card-row" key={preset.id}>
        <div className="setting-card-copy"><strong>{preset.name}</strong><p>{preset.summary}</p>
          <small>访问范围：{preset.access} · 前置：{preset.requires}{preset.env.length ? ` · 需填写 ${preset.env.map(item => item.key).join('、')}` : ''}</small></div>
        {installed.includes(preset.id) ? <span className="settings-state"><i aria-hidden="true" />已添加</span>
          : <Button onClick={() => onAdd(preset.id)} aria-label={`添加${preset.name}`}>添加</Button>}
      </div>)}
    </div>)}
  </SettingsDisclosure>;
}
