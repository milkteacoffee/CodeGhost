/** Git 模式的有界词法着色；不求值、不匹配工作区、不复用 Shell 语义。 */
function escape(text: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return text.replace(/[&<>"']/g, character => entities[character]);
}
function token(kind: string, text: string): string { return '<span class="' + kind + '">' + escape(text) + '</span>'; }

function classEnd(text: string, start: number): number {
  let cursor = start + 1, noPosixEnd = false;
  if (text[cursor] === '!' || text[cursor] === '^') cursor++;
  if (text[cursor] === ']') cursor++;
  for (; cursor < text.length; cursor++) {
    if (text[cursor] === '\\') { cursor++; continue; }
    if (!noPosixEnd && text[cursor] === '[' && text[cursor + 1] === ':') {
      const end = text.indexOf(':]', cursor + 2);
      if (end >= 0) { cursor = end + 1; continue; }
      noPosixEnd = true;
    }
    if (text[cursor] === ']') return cursor;
  }
  return -1;
}

function pattern(text: string, allowNegation: boolean): string {
  let html = '', plain = '', noClosingClass = false;
  const flush = () => { html += escape(plain); plain = ''; };
  for (let cursor = 0; cursor < text.length; cursor++) {
    const character = text[cursor];
    if (character === '\\' && cursor + 1 < text.length) {
      flush(); html += token('cg-ignore-escape', text.slice(cursor, cursor + 2)); cursor++; continue;
    }
    if (allowNegation && cursor === 0 && character === '!') {
      flush(); html += token('cg-ignore-negation', character); continue;
    }
    if (character === '*' || character === '?') {
      flush(); let end = cursor + 1;
      while (text[end] === '*' || text[end] === '?') end++;
      html += token('cg-ignore-glob', text.slice(cursor, end)); cursor = end - 1; continue;
    }
    if (character === '/') { flush(); html += token('cg-ignore-separator', character); continue; }
    if (character === '[' && !noClosingClass) {
      const end = classEnd(text, cursor);
      if (end >= 0) { flush(); html += token('cg-ignore-glob', text.slice(cursor, end + 1)); cursor = end; continue; }
      // 第一次扫描已证明剩余片段无可闭合字符类；不在每个 '[' 上重复扫描。
      noClosingClass = true;
    }
    plain += character;
  }
  flush(); return html;
}

function attributes(line: string): string {
  let cursor = 0, html = '', first = true;
  while (cursor < line.length) {
    if (line[cursor] === ' ' || line[cursor] === '\t') { html += line[cursor++]; continue; }
    const start = cursor, quoted = first && line[cursor] === '"';
    if (quoted) cursor++;
    while (cursor < line.length) {
      if (line[cursor] === '\\' && cursor + 1 < line.length) { cursor += 2; continue; }
      if (quoted && line[cursor] === '"') { cursor++; break; }
      if (!quoted && (line[cursor] === ' ' || line[cursor] === '\t')) break;
      cursor++;
    }
    const value = line.slice(start, cursor);
    if (first) {
      html += value.startsWith('[attr]') ? token('hljs-meta', '[attr]') + escape(value.slice(6)) : pattern(value, false);
      first = false; continue;
    }
    const state = value[0] === '-' || value[0] === '!' ? value[0] : '';
    const body = value.slice(state.length), equals = body.indexOf('=');
    if (state) html += token('cg-ignore-negation', state);
    html += token('hljs-attr', equals < 0 ? body : body.slice(0, equals));
    if (equals >= 0) html += token('cg-git-equals', '=') + token('hljs-string', body.slice(equals + 1));
  }
  return html;
}

export function highlightGitConfig(text: string, language: 'gitignore' | 'gitattributes'): string {
  return text.split(/(\r\n|\r|\n)/).map((part, index) => {
    if (index % 2) return part;
    const bom = index === 0 && part.startsWith('\uFEFF') ? '\uFEFF' : '';
    const line = part.slice(bom.length);
    const comment = language === 'gitignore' ? line.startsWith('#') : /^[\t ]*#/.test(line);
    return bom + (comment ? token('hljs-comment cg-git-comment', line) : language === 'gitignore' ? pattern(line, true) : attributes(line));
  }).join('');
}
