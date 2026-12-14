import { Switch } from './ui/Switch';
import { Tooltip } from './Tooltip';
import { composerReasoningLabel, composerReasoningOptions, type ComposerReasoningCapability } from '../lib/composerReasoning';

/** 模型菜单内的唯一思考入口；原始档位值由宿主提供，显示翻译不改变协议。 */
export function ModelReasoningOptions({ capability, value, defaults, disabled, english, onChange, onConfigure }: {
  capability: ComposerReasoningCapability; value: string; defaults?: boolean; disabled?: boolean; english?: boolean;
  onChange: (value: string) => void; onConfigure?: () => void;
}) {
  const adjustable = composerReasoningOptions(capability, defaults).length > 0;
  const enabled = value !== 'off' && value !== '';
  const note = capability.kind === 'always' ? english ? 'Always on' : '始终思考，模型不支持关闭'
    : capability.kind === 'none' ? english ? 'Not adjustable' : '此模型不支持可调思考'
      : capability.kind === 'unknown' ? english ? 'Model default' : '跟随模型默认'
        : capability.kind === 'toggle' ? english ? 'On / off' : '仅支持开启 / 关闭' : '';
  return <div className="mp-top cg-model-reasoning" role="group" aria-label="当前模型思考设置">
    <span className="mp-top-lbl">{english ? 'Thinking' : '思考'}</span>
    {adjustable && (defaults || capability.kind === 'effort') && <div className="mp-chips">
      {defaults && <button type="button" className={`mp-chip ${value === '' ? 'on' : ''}`} disabled={disabled}
        aria-label="默认思考" aria-pressed={value === ''} onClick={() => onChange('')}>{english ? 'Default' : '默认'}</button>}
      {capability.kind === 'effort' && capability.levels.map(level => <Tooltip key={level} label={`${composerReasoningLabel(level, english)}思考`}>
        <button type="button" className={`mp-chip ${enabled && value === level ? 'on' : ''}`} disabled={disabled}
          aria-label={`${composerReasoningLabel(level, english)}思考`} aria-pressed={enabled && value === level}
          onClick={() => onChange(level)}>{composerReasoningLabel(level, english)}</button>
      </Tooltip>)}
    </div>}
    {note && <span className="hint">{note}</span>}
    {onConfigure && <Tooltip label="配置思考" description="按供应商文档设置当前模型的思考能力。">
      <button type="button" className="btn ghost text-xs!" onClick={onConfigure}>{english ? 'Configure' : '配置思考'}</button>
    </Tooltip>}
    {adjustable && capability.canDisable && <Tooltip label="思考开关" description="只发送当前模型支持的思考参数。">
      <Switch checked={enabled} disabled={disabled} aria-label="思考开关"
        onCheckedChange={next => onChange(next ? capability.kind === 'toggle' ? 'on'
          : capability.levels.includes(value) ? value : capability.defaultLevel ?? capability.levels[0] : 'off')} />
    </Tooltip>}
    {capability.kind === 'effort' && !capability.canDisable && <span className="hint">{english ? 'Always on' : '不可关闭'}</span>}
  </div>;
}
