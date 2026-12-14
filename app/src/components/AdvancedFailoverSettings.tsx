import { SettingsDisclosure } from './SettingsDisclosure';
import { FAILOVER_TUNING_FIELDS, failoverTuning, type FailoverTuning } from '../api/failoverTuning';
import { Tooltip } from './Tooltip';

export function AdvancedFailoverSettings({ value, onChange }: {
  value?: Partial<FailoverTuning>;
  onChange: (value?: Partial<FailoverTuning>) => void;
}) {
  const effective = failoverTuning({ advanced: value });
  return <SettingsDisclosure className="mm-tuning" label="高级切换参数">

    <p className="hint">留空跟随默认；保存路由策略后立即生效，无需重启。不会扩大未授权的供应商队列。</p>
    <div className="mm-tuning-grid">
      {Object.entries(FAILOVER_TUNING_FIELDS).map(([name, field]) => {
        const key = name as keyof FailoverTuning;
        return <div className="field" key={key}>
          <label htmlFor={`failover-${key}`}>{field.label}</label>
          <input id={`failover-${key}`} type="number" min={field.min} max={field.max} step={1}
            value={value?.[key] ?? ''} placeholder={`默认 ${field.default}`} aria-describedby={`failover-${key}-help`}
            onChange={event => onChange({ ...value, [key]: event.target.value === '' ? undefined : Number(event.target.value) })} />
          <div id={`failover-${key}-help`} className="hint">{field.description} 范围 {field.min}–{field.max}；默认 {field.default}；保存后有效值 {effective[key]}。</div>
        </div>;
      })}
    </div>
    <Tooltip label="恢复默认切换参数" description="清除高级参数覆盖，点击保存路由策略后生效。" placement="top">
      <button type="button" className="btn" onClick={() => onChange(undefined)}>恢复默认切换参数</button>
    </Tooltip>
  </SettingsDisclosure>;
}
