/** 配置词法扫描保留每个字符；引号内 # 不作注释，多行字符串不误识别成新键。 */
export function highlightConfig(text: string): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
  let quote = '';
  return text.split(/(\r?\n)/).map(line => {
    if (/^\r?\n$/.test(line)) return line;
    if (!quote && /^\s*[#!]/.test(line)) return '<span class="hljs-comment">' + escape(line) + '</span>';
    const match = !quote && /^(\s*(?:export\s+)?)([\w.-]+)(\s*)([=:])(.*)$/.exec(line);
    if (!quote && !match) return escape(line);
    const value = match ? match[5] : line;
    let comment = value.length, escaped = false;
    for (let index = 0; index < value.length; index++) {
      const char = value[index];
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (quote) { if (char === quote) quote = ''; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '#' && (index === 0 || /\s/.test(value[index - 1]))) { comment = index; break; }
    }
    const prefix = match ? escape(match[1]) + '<span class="hljs-attr">' + escape(match[2]) + '</span>' + escape(match[3]) + '<span class="cg-config-equals">' + match[4] + '</span>' : '';
    return prefix + '<span class="cg-config-value">' + escape(value.slice(0, comment)) + '</span>'
      + (comment < value.length ? '<span class="hljs-comment">' + escape(value.slice(comment)) + '</span>' : '');
  }).join('');
}
