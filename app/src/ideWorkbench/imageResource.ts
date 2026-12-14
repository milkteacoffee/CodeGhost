import { request } from './protocol';
import { sanitizePreviewSvg } from '../api/artifactPreview';

/** 分块传输受工作区约束的图片，避免扩大单帧上限；文件变化立即放弃本次结果。 */
export async function loadIdeImage(path: string): Promise<string> {
  let content = '', digest = '', offset = 0, mime = '';
  for (let count = 0; count < 80; count++) {
    const data = await request<{ mime: string; content: string; digest: string; next: number | null; total: number }>('inspect',
      { operation: 'workspace', payload: { action: 'imageResource', path, offset, ...(digest ? { digest } : {}) } });
    if (!/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(data.mime) || !/^[A-Za-z0-9+/]*={0,2}$/.test(data.content)
      || data.content.length > 180000 || data.total > 14000000 || digest && digest !== data.digest) throw new Error('图片预览已变化，请重试');
    content += data.content; digest = data.digest; mime = data.mime;
    if (data.next === null) {
      if (content.length !== data.total) throw new Error('图片尚未读取完整');
      if (mime === 'image/svg+xml') {
        if (!/\.svg$/i.test(path) || content.length > 350_000) throw new Error('SVG图标超出预览范围');
        const bytes = Uint8Array.from(atob(content), character => character.charCodeAt(0));
        const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        const safe = sanitizePreviewSvg(source);
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(safe.html);
      }
      return `data:${mime};base64,${content}`;
    }
    if (data.next !== offset + data.content.length || data.next <= offset) throw new Error('图片分页无效');
    offset = data.next;
  }
  throw new Error('图片较大，请在 IDE 中打开');
}
