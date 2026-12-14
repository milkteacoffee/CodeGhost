/** 本地剥离排版标记；保留代码、路径、链接目标、否定词和原文语言，不调用模型。 */
export function compactMemoryText(text: string): string {
  let fence = '';
  const lines = text.replace(/\r\n/g, '\n').split('\n').map(line => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker && (!fence || marker[1][0] === fence)) { fence = fence ? '' : marker[1][0]; return ''; }
    if (fence) return line;
    const plain = line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/^\s{0,3}>\s?/, '')
      .replace(/^\s*(?:[-+*]|\d+[.)])\s+(?:\[([ xX])\]\s*)?/, (_whole, checked: string | undefined) => checked === undefined ? '' : checked.toLowerCase() === 'x' ? '已完成：' : '待办：');
    return plain.split(/(`+[^`\n]*`+)/g).map(part => {
      if (part.startsWith('`')) return part.replace(/^`+|`+$/g, '');
      return part.replace(/!?(\[([^\]\n]+)\])\(([^)\n]+)\)/g, (_whole, _label, label: string, href: string) => label === href ? label : `${label} (${href})`)
        .replace(/(\*\*|__)(\S(?:.*?\S)?)\1/g, '$2')
        .replace(/(^|\s)([*_])(\S(?:[^\n]*?\S)?)\2(?=\s|[，。,.!?]|$)/g, '$1$3');
    }).join('');
  });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function memoryPromptEntry(title: string, content: string): string {
  return `- ${title}\n${compactMemoryText(content).split('\n').map(line => `  ${line}`).join('\n')}`;
}
