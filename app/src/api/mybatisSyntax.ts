type Highlight = (text: string, language: 'xml' | 'sql') => string;
type Part = { start: number; end: number; kind: 'xml' | 'sql' | 'cdata'; sqlEnd?: boolean };
type Markup = { end: number; kind: 'tag' | 'comment' | 'cdata' | 'meta'; name?: string;
  closing?: boolean; selfClosing?: boolean; attributes?: Record<string, string> };
type ProtectedSql = { end: number; scope: 'string' | 'comment' | 'variable' | 'meta'; closed: boolean; lineComment?: boolean };
const STATEMENTS = new Set(['select', 'insert', 'update', 'delete', 'sql']);
const DYNAMIC = new Set(['if', 'choose', 'when', 'otherwise', 'trim', 'where', 'set', 'foreach', 'bind', 'include', 'property', 'selectKey']);
const MAPPER_CONFIG = new Set(['cache', 'cache-ref', 'resultMap', 'parameterMap']);
const SPACE = /[ \t\r\n]/;
const NAME = /^[A-Za-z_][\w.:-]*/;

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}
const span = (scope: string, text: string, placeholder = false) => `<span class="hljs-${scope}${placeholder ? ' cg-mybatis-placeholder' : ''}">${escape(text)}</span>`;

/** 只读取原文边界；DOCTYPE 的引号/内部子集不参与标签识别，更不会解析或加载实体。 */
function markupAt(text: string, start: number): Markup | undefined {
  const tail = text.slice(start);
  for (const [open, close, kind] of [['<!--', '-->', 'comment'], ['<![CDATA[', ']]>', 'cdata'], ['<?', '?>', 'meta']] as const) {
    if (!tail.startsWith(open)) continue;
    const end = text.indexOf(close, start + open.length);
    return end < 0 ? undefined : { end: end + close.length, kind };
  }
  if (/^<!DOCTYPE\s/.test(tail)) {
    let quote = '', depth = 0;
    for (let index = start + 9; index < text.length; index++) {
      const character = text[index];
      if (quote) { if (character === quote) quote = ''; continue; }
      if (text.startsWith('<!--', index)) {
        const end = text.indexOf('-->', index + 4); if (end < 0) return;
        index = end + 2; continue;
      }
      if (character === '"' || character === "'") quote = character;
      else if (character === '[') depth++;
      else if (character === ']') { if (--depth < 0) return; }
      else if (character === '>' && !depth) return { end: index + 1, kind: 'meta' };
    }
    return;
  }
  let index = start + 1;
  const closing = text[index] === '/'; if (closing) index++;
  const name = NAME.exec(text.slice(index))?.[0]; if (!name) return;
  index += name.length;
  const attributes: Record<string, string> = Object.create(null);
  while (index < text.length) {
    const before = index;
    while (SPACE.test(text[index] ?? '')) index++;
    if (text[index] === '>') return { end: index + 1, kind: 'tag', name, closing, attributes };
    if (!closing && text.startsWith('/>', index)) return { end: index + 2, kind: 'tag', name, selfClosing: true, attributes };
    if (closing || before === index) return;
    const attribute = NAME.exec(text.slice(index))?.[0]; if (!attribute || Object.hasOwn(attributes, attribute)) return;
    index += attribute.length;
    while (SPACE.test(text[index] ?? '')) index++;
    if (text[index++] !== '=') return;
    while (SPACE.test(text[index] ?? '')) index++;
    const quote = text[index++]; if (quote !== '"' && quote !== "'") return;
    const end = text.indexOf(quote, index); if (end < 0 || text.slice(index, end).includes('<')) return;
    attributes[attribute] = text.slice(index, end); index = end + 1;
  }
}

/** 只对词法状态读取内建/数字 XML 字符；输出始终使用未经解码的原始切片。 */
function sqlUnit(text: string, start: number, limit: number, entities: boolean): { value: string; end: number } {
  if (entities && text[start] === '&') {
    const entity = /^&(?:amp|lt|gt|apos|quot|#\d{1,7}|#x[\da-fA-F]{1,6});/.exec(text.slice(start, Math.min(limit, start + 12)))?.[0];
    if (entity) {
      const name = entity.slice(1, -1), named: Record<string, string> = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
      const code = name.startsWith('#x') ? Number.parseInt(name.slice(2), 16) : name.startsWith('#') ? Number(name.slice(1)) : undefined;
      return { value: code !== undefined && code <= 0x10ffff ? String.fromCodePoint(code) : named[name] ?? entity, end: start + entity.length };
    }
  }
  return { value: text[start], end: start + 1 };
}

function placeholderEnd(text: string, start: number, limit: number, entities: boolean): number | undefined {
  let depth = 1, quote = '';
  for (let index = start + 2; index < limit;) {
    const unit = sqlUnit(text, index, limit, entities); index = unit.end;
    if (unit.value === '\\') { if (index < limit) index = sqlUnit(text, index, limit, entities).end; continue; }
    if (quote) { if (unit.value === quote) quote = ''; continue; }
    if (unit.value === '"' || unit.value === "'") quote = unit.value;
    else if (unit.value === '{') depth++;
    else if (unit.value === '}' && !--depth) return index;
  }
}

/** 字符串、引用标识符、注释及占位符是不可再嵌套着色的原子，不能借其中的伪标签改变 XML 栈。 */
function protectedSqlAt(text: string, start: number, limit: number, entities: boolean, closingTag?: string): ProtectedSql | undefined {
  if ((text[start] === '#' || text[start] === '$') && text[start + 1] === '{') {
    const end = placeholderEnd(text, start, limit, entities);
    return { end: end ?? limit, scope: 'meta', closed: end !== undefined };
  }
  const first = sqlUnit(text, start, limit, entities), next = sqlUnit(text, first.end, limit, entities);
  if (first.value === '-' && next.value === '-') {
    let index = next.end;
    while (index < limit) {
      const unit = sqlUnit(text, index, limit, entities);
      if (unit.value === '\n' || unit.value === '\r') break;
      // 只接受当前 XML 栈顶的闭合；注释里的 <if>、</where> 等伪动态标签仍为注释原文。
      if (closingTag && text.startsWith('</' + closingTag, index)) {
        const markup = markupAt(text, index);
        if (markup?.kind === 'tag' && markup.closing && markup.name === closingTag) break;
      }
      index = unit.end;
    }
    return { end: index, scope: 'comment', closed: index < limit, lineComment: true };
  }
  if (first.value === '/' && next.value === '*') {
    let index = next.end;
    while (index < limit) {
      const unit = sqlUnit(text, index, limit, entities), following = sqlUnit(text, unit.end, limit, entities);
      if (unit.value === '*' && following.value === '/') return { end: following.end, scope: 'comment', closed: true };
      index = unit.end;
    }
    return { end: limit, scope: 'comment', closed: false };
  }
  if (['\'', '"', '`', '['].includes(first.value)) {
    const close = first.value === '[' ? ']' : first.value;
    let index = first.end;
    while (index < limit) {
      const unit = sqlUnit(text, index, limit, entities); index = unit.end;
      if (unit.value === '\\' && index < limit) { index = sqlUnit(text, index, limit, entities).end; continue; }
      if (unit.value !== close) continue;
      const following = sqlUnit(text, index, limit, entities);
      if (following.value === close) { index = following.end; continue; }
      return { end: index, scope: first.value === "'" ? 'string' : 'variable', closed: true };
    }
    return { end: limit, scope: first.value === "'" ? 'string' : 'variable', closed: false };
  }
  const dollar = /^\$(?:[A-Za-z_]\w*)?\$/.exec(text.slice(start, limit))?.[0];
  if (dollar) {
    const end = text.indexOf(dollar, start + dollar.length);
    const closed = end >= 0 && end + dollar.length <= limit;
    return { end: closed ? end + dollar.length : limit, scope: 'string', closed };
  }
}

function mapperParts(text: string): Part[] | undefined {
  const parts: Part[] = [], stack: { name: string; sql: boolean }[] = [];
  let root = false, complete = false, statements = 0;
  const add = (start: number, end: number, kind: Part['kind'], sqlEnd = false) => {
    const last = parts.at(-1);
    if (kind !== 'cdata' && last?.kind === kind && last.end === start && !last.sqlEnd) { last.end = end; last.sqlEnd = sqlEnd; }
    else parts.push({ start, end, kind, sqlEnd });
  };
  for (let index = 0; index < text.length;) {
    const parent = stack.at(-1), sql = Boolean(parent?.sql);
    if (sql) {
      const protectedPart = protectedSqlAt(text, index, text.length, true, parent!.name);
      if (protectedPart) {
        if (!protectedPart.closed || /<!\[CDATA\[|\]\]>/.test(text.slice(index, protectedPart.end))) return;
        add(index, protectedPart.end, 'sql'); index = protectedPart.end; continue;
      }
    }
    if (text[index] !== '<') {
      if ((!parent || parent.name === 'mapper') && !SPACE.test(text[index]) && !(index === 0 && text[index] === '\uFEFF')) return;
      add(index, index + 1, sql ? 'sql' : 'xml'); index++; continue;
    }
    const markup = markupAt(text, index);
    if (!markup) {
      // 原始 SQL 比较符 < / <= / <> 不是标签；像未闭合标签的文本则保守回退。
      if (!sql || /^<(?:\/?[A-Za-z_:]|!|\?)/.test(text.slice(index))) return;
      add(index, index + 1, 'sql'); index++; continue;
    }
    if (markup.kind === 'cdata') {
      if (!parent) return;
      if (sql) {
        add(index, index + 9, 'cdata'); add(index + 9, markup.end - 3, 'sql'); add(markup.end - 3, markup.end, 'cdata');
      } else add(index, markup.end, 'xml');
    } else if (markup.kind === 'tag') {
      const name = markup.name!;
      if (markup.closing) {
        if (parent?.name !== name) return;
        stack.pop(); if (!stack.length) complete = true;
      } else {
        if (!parent) {
          if (root || complete || name !== 'mapper' || markup.selfClosing || !markup.attributes?.namespace?.trim()) return;
          root = true;
        } else if (parent.name === 'mapper') {
          if (STATEMENTS.has(name)) {
            if (!markup.attributes?.id?.trim()) return;
            statements++;
          } else if (!MAPPER_CONFIG.has(name)) return;
        } else if (sql && !DYNAMIC.has(name)) return;
        if (!markup.selfClosing) stack.push({ name, sql: sql || parent?.name === 'mapper' && STATEMENTS.has(name) });
      }
      add(index, markup.end, 'xml', Boolean(markup.closing && STATEMENTS.has(name)));
    } else {
      if (markup.kind === 'meta' && text.startsWith('<!DOCTYPE', index) && (root || parent)) return;
      add(index, markup.end, 'xml');
    }
    index = markup.end;
  }
  return root && complete && !stack.length && statements > 0 ? parts : undefined;
}

/** 分片不重置 SQL 作用域：不能确认在 CDATA/XML 边界前已结束时，整份退回普通 XML。 */
function independentSqlParts(text: string, parts: Part[]): boolean {
  let cdata = false;
  for (let partIndex = 0; partIndex < parts.length; partIndex++) {
    const part = parts[partIndex];
    if (part.kind === 'cdata') { cdata = !cdata; continue; }
    if (part.kind !== 'sql') continue;
    const source = text.slice(part.start, part.end), entities = !cdata;
    for (let index = 0; index < source.length;) {
      const protectedPart = protectedSqlAt(source, index, source.length, entities);
      if (protectedPart) {
        if (!protectedPart.closed) {
          // 无换行的行注释只允许在确定的语句闭合前结束；跨 CDATA/动态 XML 不能当作新 SQL。
          let next = partIndex + 1;
          if (cdata && parts[next]?.kind === 'cdata' && text.slice(parts[next].start, parts[next].end) === ']]>') next++;
          while (parts[next]?.kind === 'xml' && !parts[next].sqlEnd) next++;
          if (!protectedPart.lineComment || !parts[next]?.sqlEnd) return false;
        }
        index = protectedPart.end; continue;
      }
      // 分隔符自身也可能跨片（例如 /<![CDATA[* comment */]]>）；不猜测其语义。
      const unit = sqlUnit(source, index, source.length, entities);
      if (unit.end === source.length && !parts[partIndex + 1]?.sqlEnd && ['/', '-', '$', '#', '&', '\\'].includes(unit.value)) return false;
      index = unit.end;
    }
  }
  return true;
}

function highlightSql(text: string, highlight: Highlight, entities: boolean): string {
  const result: string[] = [];
  let plain = 0;
  const flush = (end: number) => { if (end > plain) result.push(highlight(text.slice(plain, end), 'sql')); };
  for (let index = 0; index < text.length;) {
    const protectedPart = protectedSqlAt(text, index, text.length, entities);
    if (protectedPart) {
      flush(index); result.push(span(protectedPart.scope, text.slice(index, protectedPart.end), protectedPart.scope === 'meta'));
      index = protectedPart.end; plain = index; continue;
    }
    const entity = entities && text[index] === '&' ? /^&(?:[A-Za-z_][\w.:-]*|#\d+|#x[\da-fA-F]+);/.exec(text.slice(index))?.[0] : undefined;
    if (entity) {
      flush(index); result.push(span('symbol', entity)); index += entity.length; plain = index; continue;
    }
    index++;
  }
  flush(text.length);
  return `<span class="cg-mybatis-sql">${result.join('')}</span>`;
}

/** 仅供显式 xml 使用：完整 mapper/语句才混合着色；不解析 XML、不执行 OGNL、不展开 include 或实体。 */
export function highlightMybatisSyntax(text: string, highlight: Highlight): string | undefined {
  const parts = mapperParts(text); if (!parts || !independentSqlParts(text, parts)) return;
  let cdata = false;
  return parts.map(part => {
    const source = text.slice(part.start, part.end);
    if (part.kind === 'cdata') { cdata = !cdata; return span('meta', source); }
    return part.kind === 'sql' ? highlightSql(source, highlight, !cdata) : highlight(source, 'xml');
  }).join('');
}
