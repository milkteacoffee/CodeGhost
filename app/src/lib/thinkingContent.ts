import { splitModelToolContent } from './modelToolContent';

export interface ThinkingSegment { kind: 'text' | 'thinking'; text: string }
export interface ThinkingContent { segments: ThinkingSegment[]; pending: boolean }

/** 展示适配：不改会话/签名回放，不执行HTML；代码与转义中的标签是原文。 */
export function splitThinkingContent(source: string, streaming = false): ThinkingContent {
  if (!/[<&]/.test(source)) return { segments: source ? [{ kind: 'text', text: source }] : [], pending: false };
  const segments: ThinkingSegment[] = [];
  const toolBlocks = splitModelToolContent(source, streaming).segments.filter(segment => segment.kind === 'tool');
  let toolIndex = 0;
  const tag = /<\s*(\/?)think(?:ing)?\s*>/iy;
  const markers = ['<think>', '</think>', '<thinking>', '</thinking>'];
  let depth = 0, buffer = '', fence = '', inline = 0, pending = false;
  let emptyBoundary = -1, outerContentStart = 0;
  const append = (kind: ThinkingSegment['kind'], text: string) => {
    if (!text) return;
    const last = segments.at(-1);
    if (last?.kind === kind) last.text += text;
    else segments.push({ kind, text });
  };
  const flush = () => { append(depth ? 'thinking' : 'text', buffer); buffer = ''; };
  for (let index = 0; index < source.length;) {
    const tool = toolBlocks[toolIndex];
    if (tool && index === tool.start) { buffer += tool.text; index = tool.end; toolIndex++; continue; }
    const char = source[index];
    if (!inline && (index === 0 || source[index - 1] === '\n')) {
      const end = source.indexOf('\n', index);
      const line = source.slice(index, end < 0 ? source.length : end);
      if (!fence && /^(?: {4}|\t)/.test(line)) {
        buffer += line + (end < 0 ? '' : '\n'); index += line.length + (end < 0 ? 0 : 1); continue;
      }
      const marker = /^(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (marker && (!fence || marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim())) {
        fence = fence ? '' : marker[1];
        buffer += line + (end < 0 ? '' : '\n'); index += line.length + (end < 0 ? 0 : 1); continue;
      }
    }
    if (fence) { buffer += char; index++; continue; }
    if (char === '\\' && index + 1 < source.length) { buffer += source.slice(index, index + 2); index += 2; continue; }
    if (char === '`') {
      let end = index + 1; while (source[end] === '`') end++;
      const size = end - index;
      if (!inline) inline = size;
      else if (inline === size) inline = 0;
      buffer += source.slice(index, end); index = end; continue;
    }
    if (!inline && char === '<') {
      tag.lastIndex = index;
      const match = tag.exec(source);
      if (match) {
        flush();
        if (!match[1]) { if (!depth) outerContentStart = tag.lastIndex; depth++; emptyBoundary = -1; }
        else if (depth) {
          depth--;
          // Some relays emit an empty wrapper followed by its body and another close.
          if (!depth && !source.slice(outerContentStart, index).trim()) emptyBoundary = segments.length;
        } else if (emptyBoundary >= 0) {
          for (const segment of segments.slice(emptyBoundary)) segment.kind = 'thinking';
          emptyBoundary = -1;
        } else if (segments.length) append('text', '\n\n');
        index = tag.lastIndex; continue;
      }
      if (streaming && source.length - index <= 32
        && markers.some(marker => marker.startsWith(source.slice(index).replace(/\s/g, '').toLowerCase()))) { pending = true; break; }
    }
    buffer += char; index++;
  }
  flush();
  return { segments: segments.filter(segment => segment.text.trim()), pending: pending || depth > 0 };
}

/** 已经由供应商放入思考字段的文本，只移除包装，仍留在原思考卡片。 */
export function thinkingDisplayText(text: string, streaming = false): string {
  return splitThinkingContent(text, streaming).segments.map(segment => segment.text).join('\n\n').trim();
}
