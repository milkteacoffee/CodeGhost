/** 本地增强只整理用户原意，新增执行要求必须经预览采用，不调用模型或执行工具。 */
export const DEFAULT_ENHANCEMENT_TEMPLATE = '## 任务目标\n{{prompt}}\n\n## 执行与验收\n- 先检查相关上下文，保留已有约定和必要约束。\n- 发现影响结果的关键信息缺失时，明确说明，不编造前提。\n- 完成后验证结果，说明实际改动、验证依据及尚未解决的问题。';
export const MAX_ENHANCEMENT_TEMPLATE_LENGTH = 6000;

/** 自定义模板必须保留完整输入占位，避免用户原始需求被静默删除。 */
export function checkedEnhancementTemplate(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_ENHANCEMENT_TEMPLATE_LENGTH
    || !value.includes('{{prompt}}') || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) {
    throw new Error('模板须包含 {{prompt}}，长度不超过6000字');
  }
  return value;
}

export function enhancePromptDraft(value: string, template = DEFAULT_ENHANCEMENT_TEMPLATE): string {
  const prompt = value.trim();
  if (!prompt) throw new Error('先输入需要增强的需求');
  if (prompt.length > 12000) throw new Error('输入较长，请选取或精简需要增强的需求');
  checkedEnhancementTemplate(template);
  if (template === DEFAULT_ENHANCEMENT_TEMPLATE && prompt.includes('## 任务目标') && prompt.includes('## 执行与验收')) return prompt;
  return template.split('{{prompt}}').join(prompt);
}
