import { invoke } from '@tauri-apps/api/core';
import { withAttachmentPreview } from './attachmentPreview';
import textExtensions from '../data/textExtensions.json';
import { AUDIO_INPUT_NOTICE, AUDIO_MIME, MAX_AUDIO_ATTACHMENT_BYTES, audioBlobFormat, validateAudioAttachment } from './audioAttachments';
export { MAX_AUDIO_ATTACHMENT_BYTES } from './audioAttachments';

export interface AttachmentData {
  imageLabel?: string;
  name: string;
  path: string;
  kind: 'text' | 'image' | 'video' | 'audio';
  mime: string;
  size: number;
  content: string;
  preview?: string;
  frames?: Array<{ content: string; mime: string; size: number; timestampMs: number; frameIndex: number }>;
  durationMs?: number;
  totalFrames?: number;
  notice?: string;
  transcriptionOnly?: boolean;
  audio?: AttachmentData;
}

export const MAX_ATTACHMENTS = 20;
export const MAX_ATTACHMENT_TOTAL_BYTES = 40 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export type WorkspaceMediaData = Omit<AttachmentData, 'kind'> & { kind: 'text' | 'image' | 'audio' };

export function validateAttachments(attachments: readonly AttachmentData[]): void {
  if (attachments.length > MAX_ATTACHMENTS) throw new Error(`附件数量不能超过${MAX_ATTACHMENTS}个`);
  let total = 0;
  for (const item of attachments) {
    if (!['text', 'image', 'video', 'audio'].includes(item.kind)) throw new Error('附件类型无效；不会静默丢弃附件');
    if (!Number.isSafeInteger(item.size) || item.size < 0) throw new Error('附件大小无效');
    if (item.kind === 'audio') { validateAudioAttachment(item); }
    if (item.kind === 'video') {
      if (item.size > MAX_VIDEO_ATTACHMENT_BYTES) throw new Error('视频原文件不能超过100 MiB');
      if (!item.frames?.length || item.frames.length > 8 || !item.notice || !Number.isFinite(item.durationMs) || item.durationMs! <= 0 || !Number.isSafeInteger(item.totalFrames) || item.totalFrames! < item.frames.length) throw new Error('视频抽帧结果不完整，缺少帧、时长或省略说明');
      for (const [index, frame] of item.frames.entries()) {
        if (frame.mime !== 'image/jpeg' || !Number.isSafeInteger(frame.size) || frame.size <= 0 || frame.size > 2 * 1024 * 1024 || !Number.isFinite(frame.timestampMs) || frame.timestampMs < 0 || !Number.isSafeInteger(frame.frameIndex) || frame.frameIndex < 0 || frame.frameIndex >= item.totalFrames!) throw new Error('视频关键帧无效或超过大小上限');
        if (index > 0 && (frame.frameIndex <= item.frames[index - 1].frameIndex || frame.timestampMs < item.frames[index - 1].timestampMs)) throw new Error('视频关键帧顺序无效');
        if (typeof frame.content !== 'string' || frame.content.length > 4 * Math.ceil(2 * 1024 * 1024 / 3) || frame.content.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(frame.content) || frame.content.length / 4 * 3 - (frame.content.endsWith('==') ? 2 : frame.content.endsWith('=') ? 1 : 0) !== frame.size) throw new Error('视频关键帧内容与字节数不符');
        total += frame.size;
      }
      if (item.frames[0].frameIndex !== 0 || item.frames.at(-1)!.frameIndex !== item.totalFrames! - 1) throw new Error('视频抽帧必须保留首尾帧');
      total += new TextEncoder().encode(item.notice).length;
      if (item.audio) {
        validateAudioAttachment(item.audio);
        if (item.audio.transcriptionOnly !== true || item.audio.audio) throw new Error('视频音轨只允许独立ASR转写，不得嵌套或直接发送');
        total += item.audio.size;
      }
    } else total += item.size;
  }
  if (total > MAX_ATTACHMENT_TOTAL_BYTES) throw new Error('附件总大小不能超过40 MiB（含文本、文档、图片、音频及视频抽帧；视频原文件不发送）');
}

export async function readAttachment(path: string, includeVideoAudio = false): Promise<AttachmentData> {
  if (/\.(mp4|mov|webm)$/i.test(path)) {
    const video = await invoke<AttachmentData>('read_video_attachment', { path, includeAudio: includeVideoAudio });
    validateAttachments([video]);
    if (Boolean(video.audio) !== includeVideoAudio) throw new Error('视频音轨与本次选择不符，未添加部分附件');
    return video;
  }
  const attachment = await invoke<WorkspaceMediaData>('read_attachment', { path });
  if (attachment.kind === 'audio') {
    validateAudioAttachment(attachment);
    return { ...attachment, notice: AUDIO_INPUT_NOTICE };
  }
  return withAttachmentPreview({ ...attachment, kind: attachment.kind });
}

export async function readWorkspaceAttachment(path: string, workspacePath: string): Promise<WorkspaceMediaData> {
  return invoke<WorkspaceMediaData>('read_workspace_attachment', { path, workspacePath });
}

const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_EXTENSIONS = new Set(textExtensions);

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32_768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
  return btoa(binary);
}

/** 读取粘贴或浏览器拖入的 File，不依赖本地绝对路径。 */
export async function readAttachmentBlob(blob: Blob, name = 'clipboard.png'): Promise<AttachmentData> {
  const safeName = name.replace(/[\\/\0]/g, '_').slice(0, 180) || 'attachment';
  const extension = safeName.split('.').pop()?.toLowerCase() ?? '';
  if (['mp4', 'mov', 'webm'].includes(extension)) throw new Error('视频需要本机 ffmpeg 抽帧，请使用“添加附件”选择本地视频；不会直接发送整段视频');
  const isImage = IMAGE_MIME.has(blob.type);
  const audioFormat = audioBlobFormat(blob.type, extension);
  const isText = blob.type.startsWith('text/') || TEXT_EXTENSIONS.has(extension);
  if (!isImage && !isText && !audioFormat) throw new Error('不支持该附件格式；当前支持图片、音频、文本、代码和常见配置文件');
  const limit = audioFormat ? MAX_AUDIO_ATTACHMENT_BYTES : isImage ? MAX_IMAGE_ATTACHMENT_BYTES : MAX_TEXT_ATTACHMENT_BYTES;
  if (blob.size > limit) throw new Error(`附件过大：${audioFormat ? '音频' : isImage ? '图片' : '文本'}最大 ${limit / 1024 / 1024} MB`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let content: string;
  if (isImage || audioFormat) content = bytesToBase64(bytes);
  else {
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new Error('文本附件必须使用 UTF-8 编码'); }
  }
  const attachment: AttachmentData = { name: safeName, path: `clipboard://${Date.now()}-${safeName}`,
    kind: audioFormat ? 'audio' : isImage ? 'image' : 'text',
    mime: audioFormat ? AUDIO_MIME[audioFormat] : isImage ? blob.type : 'text/plain', size: blob.size, content };
  if (audioFormat) { validateAudioAttachment(attachment); attachment.notice = AUDIO_INPUT_NOTICE; }
  return withAttachmentPreview(attachment);
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
