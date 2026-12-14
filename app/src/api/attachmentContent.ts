import { validateAttachments, type AttachmentData } from './attachments';
import type { ChatContentPart } from './chat';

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
