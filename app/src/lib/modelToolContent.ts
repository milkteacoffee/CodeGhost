import { maskModelTextLiterals } from './modelTextProtection';

export interface ToolTextField { name: string; value: string }
export interface ToolTextBlock {
  kind: 'tool'; text: string; start: number; end: number; name: string; fields: ToolTextField[]; pending: boolean;
}
export type ModelTextSegment = { kind: 'text'; text: string } | ToolTextBlock;
interface ProtocolTag { start: number; end: number; tag: string; close: boolean; field: boolean; name: string; pending: boolean }
const CONTAINERS = new Set(['tool_call', 'tool_calls', 'function_call', 'function_calls', 'tool_use', 'invoke', 'function']);
const PREFIXES = ['tool_call', 'tool_calls', 'function_call', 'function_calls', 'tool_use', 'invoke', 'function=', 'parameter', 'name='];

function attributeName(attributes: string): string {
  return /^(?:\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/.exec(attributes)?.slice(1).find(Boolean)
    || /\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i.exec(attributes)?.slice(1).find(Boolean) || '';
}

function protocolTags(source: string): ProtocolTag[] {
  const masked = maskModelTextLiterals(source), indented = maskModelTextLiterals(source, false);
  const pattern = /<\s*(\/?)\s*(?:[｜|]DSML[｜|]\s*)?(tool_calls?|function_calls?|tool_use|invoke|function|parameters?|arguments|name)(?=[\s=>/]|$)([^<>]*?)(>|$)/gi;
  const tags: ProtocolTag[] = [];
  const active: string[] = [];
  for (const match of indented.matchAll(pattern)) {
    if (masked[match.index] !== '<' && !active.length) continue;
    const tag = match[2].toLowerCase(), close = Boolean(match[1]), name = attributeName(match[3]), pending = !match[4];
    const field = ['parameter', 'name'].includes(tag);
    const nestedWrapper = ['parameters', 'arguments'].includes(tag) && active.length > 0;
    if (!close && !CONTAINERS.has(tag) && !nestedWrapper && (!field || !name && !pending)) continue;
    if (!close && ['function', 'invoke'].includes(tag) && !name && !pending) continue;
    if (close && ['function', 'invoke', 'parameters', 'arguments'].includes(tag) && !active.includes(tag)) continue;
    tags.push({ start: match.index, end: match.index + match[0].length, tag, close, field, name, pending });
    if (!close) active.push(tag);
    else if (active.includes(tag)) active.splice(active.lastIndexOf(tag));
  }
  return tags;
}

/** 参数内容可能是源码，里面的标签不是新的调用；只寻找同名闭合或外层边界。 */
function fieldBoundary(tags: ProtocolTag[], index: number, outer?: string): number {
  const field = tags[index];
  let sibling = tags.length;
  for (let next = index + 1; next < tags.length; next++) {
    const tag = tags[next];
    if (tag.close && tag.tag === field.tag) return next;
    if (tag.close && tag.tag === outer) return Math.min(sibling, next);
    if (!tag.close && tag.field && tag.tag === field.tag) return next;
    if (!tag.close && tag.field && sibling === tags.length) sibling = next;
  }
  return sibling;
}

function blockEnd(tags: ProtocolTag[], index: number, source: string): { end: number; next: number; pending: boolean } {
  const root = tags[index];
  if (root.field) {
    let current = index, pending = false;
    while (current < tags.length) {
      const boundary = fieldBoundary(tags, current), closing = tags[boundary];
      const closed = closing?.close && closing.tag === tags[current].tag;
      const end = closed ? closing.end : closing?.start ?? source.length;
      const next = closed ? boundary + 1 : boundary;
      pending ||= !closed;
      if (!tags[next]?.field || tags[next].close || source.slice(end, tags[next].start).trim()) return { end, next, pending };
      current = next;
    }
  }
  let depth = 1;
  for (let next = index + 1; next < tags.length; next++) {
    const tag = tags[next];
    if (tag.field && !tag.close) { next = fieldBoundary(tags, next, root.tag) - 1; continue; }
    if (tag.tag !== root.tag) continue;
    depth += tag.close ? -1 : 1;
    if (!depth) return { end: tag.end, next: next + 1, pending: false };
  }
  return { end: source.length, next: tags.length, pending: true };
}

function blockFields(source: string, tags: ProtocolTag[], start: number, end: number): ToolTextField[] {
  const fields: ToolTextField[] = [];
  let cursor = start;
  const append = (name: string, value: string) => { if (value.trim() || name) fields.push({ name, value: name ? value : value.trim() }); };
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index];
    if (tag.start < start || tag.start >= end) continue;
    append('', source.slice(cursor, tag.start)); cursor = Math.min(tag.end, end);
    if (!tag.field || tag.close) continue;
    const boundary = fieldBoundary(tags, index, tags[0].field ? undefined : tags[0].tag);
    const closing = tags[boundary];
    append(tag.name, source.slice(tag.end, Math.min(closing?.start ?? end, end)));
    cursor = Math.min(closing?.start ?? end, end); index = boundary - 1;
  }
  append('', source.slice(cursor, end));
  return fields;
}

/** 仅分流模型正文中的伪工具协议用于展示/诊断，永远不生成可执行ToolCall。 */
export function splitModelToolContent(source: string, streaming = false): { segments: ModelTextSegment[]; pending: boolean } {
  const segments: ModelTextSegment[] = [];
  if (!source.includes('<')) return { segments: source ? [{ kind: 'text', text: source }] : [], pending: false };
  const tags = protocolTags(source);
  let cursor = 0, pending = false;
  for (let index = 0; index < tags.length;) {
    const tag = tags[index];
    if (tag.start > cursor) segments.push({ kind: 'text', text: source.slice(cursor, tag.start) });
    if (tag.close) {
      segments.push({ kind: 'tool', text: source.slice(tag.start, tag.end), start: tag.start, end: tag.end,
        name: '', fields: [], pending: tag.pending });
      cursor = tag.end; index++; continue;
    }
    const block = blockEnd(tags, index, source);
    const blockTags = tags.slice(index, block.next);
    segments.push({ kind: 'tool', start: tag.start, end: block.end, text: source.slice(tag.start, block.end),
      name: tag.field ? '' : tag.name, fields: blockFields(source, blockTags, tag.start, block.end), pending: block.pending });
    pending ||= block.pending; cursor = block.end; index = block.next;
  }
  let tail = source.slice(cursor);
  if (streaming) {
    const offset = tail.lastIndexOf('<');
    const suffix = tail.slice(offset).replace(/\s/g, '').replace(/^<\/?(?:[｜|]DSML[｜|])?/i, '').toLowerCase();
    const namespacePrefix = ['<｜DSML｜', '<|DSML|', '</｜DSML｜', '</|DSML|'].some(prefix => prefix.startsWith(tail.slice(offset)));
    if (offset >= 0 && suffix.length < 24 && (namespacePrefix || PREFIXES.some(prefix => prefix.startsWith(suffix)))) {
      // 只暂存可能尚未收全的尾部标记，后续普通比较运算会原样恢复。
      tail = tail.slice(0, offset); pending = true;
    }
  }
  if (tail) segments.push({ kind: 'text', text: tail });
  return { segments, pending };
}
