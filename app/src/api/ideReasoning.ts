import type { PowerLevel } from '../data/types';
import type { ReasoningCapability } from './modelReasoning';

export type IdeReasoning = 'inherit' | 'off' | 'on' | PowerLevel;

/** Explicit IDE controls use the same confirmed model capability as the desktop composer. */
export function resolveIdeReasoning(value: IdeReasoning, capability: ReasoningCapability): PowerLevel | undefined {
  if (value === 'inherit') return undefined;
  if (value === 'off' && capability.canDisable) return undefined;
  if (value === 'on' && ['toggle', 'effort'].includes(capability.kind)) return capability.defaultLevel;
  if (capability.levels.includes(value as PowerLevel)) return value as PowerLevel;
  throw new Error('当前模型不支持所选思考设置，请重新选择或在桌面模型设置中确认能力。');
}
