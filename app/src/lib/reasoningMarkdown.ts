/** 只在展示层分隔上游拼接的加粗标题；转义、代码和原始会话文本保持原样。 */
export function formatReasoningMarkdown(text: string): string {
  const parts: string[] = [];
  let prose = '';
  let codeDelimiter = '';
  let strongOpen = false;
  const flush = () => {
    parts.push(prose.replace(/\*{2,}/g, (stars, offset: number) => {
      const before = prose[offset - 1];
      const after = prose[offset + stars.length];
      if (stars === '**') {
        if (strongOpen && before && !/\s/.test(before)) strongOpen = false;
        else if (!strongOpen && after && !/\s/.test(after)) strongOpen = true;
      }
      return stars === '****' && strongOpen && before && after && !/\s/.test(before + after)
        ? '**\n\n**' : stars;
    }));
    prose = '';
  };
  for (let index = 0; index < text.length;) {
    const character = text[index];
    if (!codeDelimiter && character === '\\' && index + 1 < text.length) {
      flush();
      parts.push(text.slice(index, index + 2));
      index += 2;
      continue;
    }
    if (character === '`' || character === '~') {
      let end = index + 1;
      while (text[end] === character) end++;
      const delimiter = text.slice(index, end);
      if (character === '`' || delimiter.length >= 3) {
        flush();
        parts.push(delimiter);
        if (!codeDelimiter) codeDelimiter = delimiter;
        else if (delimiter === codeDelimiter) codeDelimiter = '';
        index = end;
        continue;
      }
    }
    if (codeDelimiter) parts.push(character);
    else prose += character;
    index++;
  }
  flush();
  if (strongOpen && !codeDelimiter && /\S$/.test(text)) parts.push('**');
  return parts.join('');
}
