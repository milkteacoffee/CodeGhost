import { validateAttachments, MAX_ATTACHMENT_TOTAL_BYTES, type AttachmentData } from './attachments';
import { restoreMessageAttachment, type SavedAttachment } from './messageResources';

export interface ClipboardMessage { version: 1; text: string; attachments: AttachmentData[] }
export const COMPOSER_PASTE_EVENT = 'codeghost:paste-into-composer';
/** 右键入口只通知当前输入区，读取剪贴板和迟到结果校验由共享编辑器负责。 */
export function requestComposerPaste() { window.dispatchEvent(new Event(COMPOSER_PASTE_EVENT)); }
const MARKER = 'codeghost-message-v1';
const MAX_CLIPBOARD_CHARS = 64 * 1024 * 1024;
interface ClipboardTransport { write: (text: string, html: string) => Promise<void>; read: () => Promise<{ text: string; html: string; files: File[] }> }
let transport: ClipboardTransport | undefined;
/** IDE注入本机剪贴板通道；卸载只清理自身，避免移除后来挂载的宿主。 */
export function configureClipboardTransport(next: ClipboardTransport) { transport = next; return () => { if (transport === next) transport = undefined; }; }
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** 应用内粘贴只接受有界、经过附件校验的资料；不会按HTML执行脚本或读取外链。 */
export function parseClipboardMessage(html: string): ClipboardMessage | undefined {
  if (!html.includes(MARKER)) return;
  if (html.length > MAX_CLIPBOARD_CHARS) throw new Error('剪贴板内容过大，原输入已保留');
  const encoded = /data-codeghost-message-v1="([^"]+)"/.exec(html)?.[1];
  if (!encoded) throw new Error('消息剪贴板内容不完整');
  const value = JSON.parse(decodeURIComponent(encoded)) as ClipboardMessage;
  if (value.version !== 1 || typeof value.text !== 'string' || value.text.length > 1024 * 1024 || !Array.isArray(value.attachments)) throw new Error('消息剪贴板格式无效');
  if (value.attachments.some(item => !item || typeof item !== 'object')) throw new Error('消息附件格式无效');
  value.attachments.forEach((item, index) => {
    if (item.kind !== 'image') return;
    const source = new RegExp('data-codeghost-attachment="' + index + '" src="data:(image/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]*={0,2})"').exec(html);
    if (!source) throw new Error('剪贴板图片缺失'); item.mime = source[1]; item.content = source[2];
  });
  validateAttachments(value.attachments);
  if (value.attachments.some(item => typeof item.content !== 'string' || typeof item.mime !== 'string' || typeof item.name !== 'string'
    || !item.name || item.name.length > 180 || item.content.length > MAX_ATTACHMENT_TOTAL_BYTES * 2)) throw new Error('消息附件不完整');
  for (const item of value.attachments) {
    if (item.kind === 'image' && (!/^image\/(png|jpeg|gif|webp)$/.test(item.mime) || !/^[A-Za-z0-9+/]*={0,2}$/.test(item.content)
      || item.content.length % 4 || item.size !== item.content.length / 4 * 3 - (item.content.endsWith('==') ? 2 : item.content.endsWith('=') ? 1 : 0)
      || item.size > 10 * 1024 * 1024)) throw new Error('剪贴板图片大小或内容无效');
    if (item.kind === 'text' && (new TextEncoder().encode(item.content).length !== item.size || item.size > 2 * 1024 * 1024)) throw new Error('剪贴板文本附件无效');
    item.path = 'clipboard://' + crypto.randomUUID() + '-' + item.name.replace(/[\\/]/g, '_');
  }
  return value;
}

/** 使用标准HTML承载正文与图片，自有标记保留附件信息；不嵌入可执行HTML。 */
export function clipboardMessageHtml(message: ClipboardMessage): string {
  validateAttachments(message.attachments);
  const encoded = encodeURIComponent(JSON.stringify({ ...message, attachments: message.attachments.map(item => item.kind === 'image' ? { ...item, content: '', preview: undefined } : item) }));
  if (encoded.length > MAX_CLIPBOARD_CHARS) throw new Error('消息内容过大，请分批复制附件');
  const images = message.attachments.map((item, index) => item.kind === 'image' && /^image\/(png|jpeg|webp|gif)$/.test(item.mime)
    && /^[A-Za-z0-9+/]*={0,2}$/.test(item.content) ? `<img alt="${escape(item.name)}" data-codeghost-attachment="${index}" src="data:${item.mime};base64,${item.content}">` : '').join('');
  return `<div data-${MARKER}="${encoded}"><p>${escape(message.text).replaceAll('\n', '<br>')}</p>${images}</div>`;
}

/** 一键复制正文及已保存附件；旧记录缺少原资源时明确失败，不能静默只复制文字。 */
export async function copyMessageContent(text: string, attachments: readonly SavedAttachment[] = [],
  restore: typeof restoreMessageAttachment = restoreMessageAttachment): Promise<{ previews: number }> {
  const resources: AttachmentData[] = [];
  let previews = 0;
  for (const attachment of attachments) {
    const inline = attachment as Partial<AttachmentData>;
    if (typeof inline.content === 'string' && typeof inline.mime === 'string' && typeof inline.path === 'string') {
      resources.push(inline as AttachmentData); continue;
    }
    const preview = !attachment.resourceId && attachment.kind === 'image' && /^data:(image\/jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(attachment.preview || '');
    if (preview) {
      resources.push({ name: attachment.name, kind: 'image', path: 'clipboard://historical-preview', mime: preview[1], content: preview[2],
        size: atob(preview[2]).length, notice: '旧记录仅保留预览图片' }); previews++;
    } else resources.push(await restore(attachment));
  }
  const message: ClipboardMessage = { version: 1, text, attachments: resources };
  if (transport) { await transport.write(text, resources.length ? clipboardMessageHtml(message) : ''); return { previews }; }
  if (!navigator.clipboard) throw new Error('剪贴板不可用，请重试');
  if (!resources.length) { await navigator.clipboard.writeText(text); return { previews }; }
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard.write) throw new Error('当前环境不支持图文剪贴板，可右键复制正文或单独复制图片');
  await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }),
    'text/html': new Blob([clipboardMessageHtml(message)], { type: 'text/html' }) })]);
  return { previews };
}

/** 显式粘贴保留文字和所有可用图片；权限被拒绝时不改动输入。 */
export async function readMessageClipboard(): Promise<{ text: string; html: string; files: File[] }> {
  if (transport) return transport.read();
  if (!navigator.clipboard) throw new Error('剪贴板不可用，请使用 Ctrl+V');
  if (!navigator.clipboard.read) return { text: await navigator.clipboard.readText(), html: '', files: [] };
  const items = await navigator.clipboard.read(), files: File[] = [];
  let text = '', html = '';
  for (const item of items) {
    if (item.types.includes('text/plain')) text += await (await item.getType('text/plain')).text();
    if (item.types.includes('text/html')) html += await (await item.getType('text/html')).text();
    const type = item.types.find(value => /^image\/(png|jpeg|gif|webp)$/.test(value));
    if (type) { const blob = await item.getType(type); files.push(new File([blob], '粘贴图片.' + type.split('/')[1], { type })); }
  }
  return { text, html, files };
}
