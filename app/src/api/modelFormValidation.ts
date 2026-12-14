import { MAX_MODEL_OUTPUT_TOKENS } from './modelRequestBudget';

/** 解析用户填写的 Token 数；空值表示自动，null 表示无法解析。 */
export function parseContextTokens(raw: string): number | undefined | null {
  if (!raw.trim()) return undefined;
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*([km])?$/i.exec(raw.trim().replaceAll(',', ''));
  if (!match) return null;
  const value = Number(match[1]) * (match[2]?.toLowerCase() === 'm' ? 1_000_000 : match[2] ? 1000 : 1);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** 错误字段不进入供应商草稿，避免隐式替换或清空已有模型。 */
export function validateModelForm(value: { model: string; context: string; output: string; existing: readonly string[] }): string {
  const model = value.model.trim();
  const controlCharacter = Array.from(model).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
  if (!model || controlCharacter || model.length > 256) return '请填写有效的模型 ID（不超过 256 字符）。';
  if (value.existing.includes(model)) return '该模型已存在，请从模型列表编辑。';
  const context = parseContextTokens(value.context);
  if (context === null) return '上下文窗口请输入正整数或 128K、1M。';
  const output = parseContextTokens(value.output);
  if (output === null || output !== undefined && output > MAX_MODEL_OUTPUT_TOKENS) return '最大输出 Token 超出有效范围。';
  if (context && output && output > context) return '最大输出 Token 不能大于上下文窗口。';
  return '';
}
