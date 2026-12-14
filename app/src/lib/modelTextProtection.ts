/** 只为协议识别遮住Markdown代码/转义，保留原偏移；展示和模型回放仍使用原文。 */
export function maskModelTextLiterals(source: string, protectIndentation = true): string {
  const parts: string[] = [];
  let fence = '', inline = 0;
  const hide = (text: string) => text.replace(/[^\n]/g, ' ');
  for (let index = 0; index < source.length;) {
    if (!inline && (index === 0 || source[index - 1] === '\n')) {
      const end = source.indexOf('\n', index);
      const line = source.slice(index, end < 0 ? source.length : end);
      const next = end < 0 ? source.length : end + 1;
      const marker = /^(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (marker && (!fence || marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim())) {
        fence = fence ? '' : marker[1];
        parts.push(hide(source.slice(index, next))); index = next; continue;
      }
      if (fence || protectIndentation && /^(?: {4}|\t)/.test(line)) {
        parts.push(hide(source.slice(index, next))); index = next; continue;
      }
    }
    if (source[index] === '\\' && index + 1 < source.length) {
      parts.push(hide(source.slice(index, index + 2))); index += 2; continue;
    }
    if (source[index] === '`') {
      let end = index + 1;
      while (source[end] === '`') end++;
      const size = end - index;
      if (!inline) inline = size;
      else if (size === inline) inline = 0;
      parts.push(' '.repeat(size)); index = end; continue;
    }
    parts.push(inline ? hide(source[index]) : source[index]); index++;
  }
  return parts.join('');
}
