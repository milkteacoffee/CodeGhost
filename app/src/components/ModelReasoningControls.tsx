import type { PowerLevel } from '../data/types';
import { selectedReasoningLevel, type ReasoningCapability } from '../api/modelReasoning';
import { ModelReasoningOptions } from './ModelReasoningOptions';

export function ModelReasoningControls({ capability, thinking, power, onChange, onConfigure, disabled }: {
  capability: ReasoningCapability;
  thinking: boolean;
  power: PowerLevel;
  onChange: (value: { thinking: boolean; power?: PowerLevel }) => void;
  onConfigure?: () => void;
  disabled?: boolean;
}) {
  const level = selectedReasoningLevel(capability, power);
  const value = !thinking && capability.canDisable ? 'off' : capability.kind === 'toggle' ? 'on' : level;
  return <ModelReasoningOptions capability={capability} value={value} disabled={disabled} onConfigure={onConfigure}
    onChange={next => onChange(next === 'off' ? { thinking: false }
      : { thinking: true, ...(capability.kind === 'effort' ? { power: next as PowerLevel } : {}) })} />;
}
