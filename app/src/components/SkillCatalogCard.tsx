import { SKILL_KIND_LABELS, skillCatalogVisual, type SkillCatalogEntry } from '../api/skillCatalogPresentation';
import { I } from './Icons';
import { Switch } from './ui/Switch';
import { Tooltip } from './Tooltip';
import { ChevronRight } from 'lucide-react';

/** 卡片详情与启用开关是两个独立控件，避免嵌套按钮或误触连接。 */
export function SkillCatalogCard({ entry, selected, disabled, connected, onSelect, onToggle }: {
  entry: SkillCatalogEntry; selected: boolean; disabled: boolean; connected?: boolean;
  onSelect: () => void; onToggle: (enabled: boolean) => void;
}) {
  const visual = skillCatalogVisual(entry);
  return <article className={'skills-card' + (selected ? ' selected' : '')}>
    <button type="button" className="skills-card-open" aria-pressed={selected} onClick={onSelect}
      aria-label={'查看 ' + entry.name + ' 配置'}>
      <span className={'skills-card-icon ' + visual.tone}><I name={visual.icon} size={16} /></span>
      <span className="skills-card-copy"><span className="skills-card-name"><strong>{entry.name}</strong><small>{SKILL_KIND_LABELS[entry.kind]}</small>
        <span className="skills-card-state">{entry.enabled ? '已启用' : '已停用'}{entry.kind === 'mcp' && <span className={connected ? 'connected' : ''}> · {connected === undefined ? '连接状态未检测' : connected ? '已连接' : '未连接'}</span>}</span>
        </span><span className="skills-card-description">{entry.description || '尚未填写说明'}</span>
      </span>
      <ChevronRight className="skills-card-arrow" size={16} aria-hidden="true" />
    </button>
    <div className="skills-card-control">
      {entry.kind === 'mcp' && <button type="button" className="skills-configure" onClick={onSelect} aria-label={'配置 ' + entry.name}>配置</button>}
      <Tooltip label={'启用 ' + entry.name} description={entry.kind === 'project' ? '项目技能随自动发现统一控制' : disabled ? '先开启 Skills 总开关' : undefined}>
        <Switch checked={entry.enabled} disabled={disabled} aria-label={'启用 ' + entry.name} onCheckedChange={onToggle} />
      </Tooltip>
    </div>
  </article>;
}
