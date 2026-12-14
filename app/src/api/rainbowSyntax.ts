/** 仅在语法器未标记的区段补符号和彩虹括号，不触碰字符串、注释、正则及注解。 */
export function highlightSymbols(html: string): string {
  let depth = 0;
  const brackets: string[] = [];
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const symbols = /&(?:amp|lt|gt);|[{}()[\].,;:@]+|[-+*/%=!|&^~?:]+/g;
  const punctuation = (symbol: string) => symbol.split(/([{}()[\]])/g).filter(Boolean).map(part => {
    if (!/^[{}()[\]]$/.test(part)) return '<span class="cg-syntax-' + (/^[.,;:@]+$/.test(part) ? 'punctuation' : 'operator') + '">' + part + '</span>';
    const closing = Object.hasOwn(pairs, part);
    const matched = !closing || brackets.at(-1) === pairs[part];
    if (closing && matched) brackets.pop();
    const level = brackets.length % 6;
    if (!closing) brackets.push(part);
    return '<span class="cg-syntax-punctuation cg-bracket cg-bracket-' + (matched ? level : 'unmatched') + '">' + part + '</span>';
  }).join('');
  return html.split(/(<\/?span\b[^>]*>)/g).map(part => {
    if (part.startsWith('<span')) { depth++; return part; }
    if (part.startsWith('</span')) { depth--; return part; }
    return depth ? part : part.replace(symbols, punctuation);
  }).join('');
}
