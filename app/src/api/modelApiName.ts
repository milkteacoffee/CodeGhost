/** 旧显示名与实际API模型名的既有映射；UI确认和出站复用同一合同。 */
export function toApiModelName(providerId: string, displayName: string): string {
  const map: Record<string, Record<string, string>> = {
    anthropic: {
      'Claude Opus 4.1': 'claude-opus-4-1',
      'Claude Sonnet 4.5': 'claude-sonnet-4-5',
      'Claude Haiku 4': 'claude-haiku-4',
    },
    deepseek: {
      'DeepSeek V3.2': 'deepseek-chat',
      'DeepSeek R2': 'deepseek-reasoner',
    },
    openai: {
      'GPT-5': 'gpt-5',
      'GPT-5 Codex': 'gpt-5-codex',
      'GPT-4.1': 'gpt-4.1',
      'o4-mini': 'o4-mini',
    },
    kimi: {
      'Kimi K2': 'kimi-k2-0711-preview',
      'Kimi k1.5': 'kimi-k1.5',
    },
    qwen: {
      'Qwen3-Max': 'qwen-max',
      'Qwen3-Coder': 'qwen-coder-plus',
      'Qwen2.5-VL': 'qwen-vl-max',
    },
    zhipu: {
      'GLM-4.6': 'glm-4.6',
      'GLM-4.5-Air': 'glm-4-air',
      'CodeGeeX-4': 'codegeex-4',
    },
    doubao: {
      'Doubao-Pro': 'doubao-pro',
      'Doubao-Seed-Code': 'doubao-seed-code',
    },
    minimax: {
      'MiniMax-Text-01': 'MiniMax-Text-01',
      'abab6.5s': 'abab6.5s-chat',
    },
  };
  return map[providerId]?.[displayName] ?? displayName;
}
