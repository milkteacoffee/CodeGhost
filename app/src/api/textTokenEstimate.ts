/** 本地文本估算：ASCII 沿用四字符一 Token，非 ASCII 按 UTF-16 单元计量，避免中文被低估四倍。 */
export function estimateTextTokens(text: string): number {
  let units = text.length;
  if (/[^\x00-\x7f]/.test(text)) {
    for (let index = 0; index < text.length; index++) {
      if (text.charCodeAt(index) > 127) units += 3;
    }
  }
  return Math.ceil(units / 4);
}
