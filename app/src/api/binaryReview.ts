import { formatAttachmentSize, readWorkspaceAttachment } from './attachments';
import { decodeGeneratedBase64, inspectGeneratedMedia } from './generation/media';

export function isReviewMedia(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|mp3|wav|m4a|ogg)$/i.test(path);
}

export async function describeReviewMedia(path: string, workspacePath: string): Promise<string> {
  const attachment = await readWorkspaceAttachment(path, workspacePath);
  if (attachment.kind !== 'image' && attachment.kind !== 'audio') throw new Error('不是受支持的图片或音频');
  const bytes = decodeGeneratedBase64(attachment.content);
  const gif = /\.gif$/i.test(path) && bytes.length >= 10 && ['GIF87a', 'GIF89a'].includes(String.fromCharCode(...bytes.subarray(0, 6)));
  const metadata = gif ? { dimensions: { width: bytes[6] + (bytes[7] << 8), height: bytes[8] + (bytes[9] << 8) } } : inspectGeneratedMedia(bytes, path);
  const dimensions = metadata.dimensions;
  return `${attachment.kind === 'image' ? '图片' : '音频'}${dimensions ? ` ${dimensions.width}×${dimensions.height}` : ''} · ${formatAttachmentSize(bytes.length)} · 当前工作区文件，按文件接受/拒绝；不提供文本差异`;
}
