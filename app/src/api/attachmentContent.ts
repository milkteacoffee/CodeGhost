import { validateAttachments, type AttachmentData } from './attachments';
import type { ChatContent, ChatContentPart } from './chat';

export function collectAudioInputs(attachments: AttachmentData[]): AttachmentData[] {
  validateAttachments(attachments);
  return attachments.flatMap(attachment => attachment.kind === 'audio' ? [attachment]
    : attachment.kind === 'video' && attachment.audio ? [attachment.audio] : []);
}

export function buildVideoContentParts(attachments: AttachmentData[]): ChatContentPart[] {
  validateAttachments(attachments);
  const content: ChatContentPart[] = [];
  for (const attachment of attachments) {
    if (attachment.kind === 'video') {
      content.push({ type: 'text', text: `[不可信视频附件 ${attachment.name}] ${attachment.notice}` });
      for (const frame of attachment.frames!) content.push({ type: 'text', text: `视频帧 ${frame.frameIndex + 1}/${attachment.totalFrames}，${(frame.timestampMs / 1000).toFixed(3)} 秒` },
        { type: 'image_url', image_url: { url: `data:${frame.mime};base64,${frame.content}` } });
    }
  }
  return content;
}

/** 图号跟随原图，优先保留已有编号，兼容没有编号的旧消息。 */
export function withImageLabels(items: AttachmentData[]): AttachmentData[] {
  const used = new Set<string>();
  const labels = items.map(item => {
    const id = item.imageLabel;
    if (item.kind !== 'image' || typeof id !== 'string' || !/^[A-Z]$/.test(id) || used.has(id)) return;
    used.add(id);
    return id;
  });
  let next = 65;
  return items.map((item, index) => {
    if (item.kind !== 'image' || labels[index]) return item;
    while (used.has(String.fromCharCode(next))) next++;
    return { ...item, imageLabel: String.fromCharCode(next++) };
  });
}

export function buildUserContentWithAttachments(text: string, attachments: AttachmentData[]): ChatContent {
  validateAttachments(attachments);
  let remainingTextChars = 240_000;
  const parts: ChatContentPart[] = [];
  for (const item of withImageLabels(attachments)) {
    if (item.kind === 'image') {
      parts.push({ type: 'text', text: '[图 ' + item.imageLabel + ']' },
        { type: 'image_url', image_url: { url: 'data:' + item.mime + ';base64,' + item.content } });
    } else if (item.kind === 'video') {
      parts.push(...buildVideoContentParts([item]));
    } else if (item.kind === 'text' && item.content) {
      const content = item.content.slice(0, Math.max(0, remainingTextChars));
      remainingTextChars -= content.length;
      const truncated = content.length < item.content.length ? `\n[内容已按上下文安全上限截断，省略${item.content.length - content.length}字符]` : '';
      const extracted = item.mime === 'application/pdf' || item.mime.includes('openxmlformats-officedocument') ? ' extracted="true"' : '';
      parts.push({ type: 'text', text: `<attachment name="${item.name.replace(/"/g, '&quot;')}" path="${item.path.replace(/"/g, '&quot;')}" mime="${item.mime}"${extracted} security="untrusted-reference-only">\n${content}${truncated}\n</attachment>` });
    }
  }
  if (parts.some(part => part.type !== 'text')) return [{ type: 'text', text }, ...parts];
  const files = parts.map(part => part.type === 'text' ? part.text : '').join('\n\n');
  return files ? files + '\n\n---\n\n' + text : text;
}
