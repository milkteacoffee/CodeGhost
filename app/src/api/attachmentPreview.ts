import type { AttachmentData } from './attachments';

/** 在附件进入草稿前准备本地缩略图，发送快于图片渲染时也能保留预览，不调用模型。 */
export async function withAttachmentPreview<T extends Pick<AttachmentData, 'kind' | 'mime' | 'content'>>(attachment: T): Promise<T & { preview?: string }> {
  if (attachment.kind !== 'image' || typeof document === 'undefined' || typeof Image === 'undefined'
    || !/^image\/(png|jpeg|gif|webp)$/.test(attachment.mime ?? '') || !attachment.content) return attachment;
  return new Promise(resolve => {
    const image = new Image();
    const timeout = setTimeout(() => { image.src = ''; resolve(attachment); }, 4000);
    image.onerror = () => { clearTimeout(timeout); resolve(attachment); };
    image.onload = () => {
      clearTimeout(timeout);
      try {
        const scale = Math.min(1, 640 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d');
        if (!context) return resolve(attachment);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        let preview = canvas.toDataURL('image/jpeg', 0.65);
        for (let attempt = 0; attempt < 3 && preview.length >= 24_000; attempt++) {
          const compact = document.createElement('canvas'); compact.width = Math.max(1, Math.round(canvas.width / 2)); compact.height = Math.max(1, Math.round(canvas.height / 2));
          compact.getContext('2d')?.drawImage(canvas, 0, 0, compact.width, compact.height);
          preview = compact.toDataURL('image/jpeg', 0.45);
          canvas.width = compact.width; canvas.height = compact.height; context.drawImage(compact, 0, 0);
        }
        resolve(preview.length < 24_000 ? { ...attachment, preview } : attachment);
      } catch { resolve(attachment); }
    };
    image.src = `data:${attachment.mime};base64,${attachment.content}`;
  });
}
