export interface ComposerReasoningCapability {
  kind: string; levels: readonly string[]; canDisable: boolean; defaultLevel?: string;
}

/** 只返回模型声明的档位，关闭及默认值由宿主真实能力决定。 */
export function composerReasoningOptions(capability: ComposerReasoningCapability, defaults = false) {
  if (!['effort', 'toggle'].includes(capability.kind)) return [];
  return [...(defaults ? [''] : []), ...(capability.canDisable ? ['off'] : []),
    ...(capability.kind === 'toggle' ? ['on'] : capability.levels)];
}

export function composerReasoningLabel(value: string, english = false): string {
  if (!value) return english ? 'Default' : '默认';
  if (english) return value;
  return ({ off: '关闭', on: '开启', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高',
    minimal: '轻量', always: '始终开启' } as Record<string, string>)[value] ?? value;
}
