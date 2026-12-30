import assert from 'node:assert/strict';
import { chatContentToText, toAnthropicContent } from '../api/chat';
import { extractExplicitHttpsUrls, formatWebContexts, htmlToReadableText, validateWebContextUrl } from '../api/webContext';
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES, MAX_IMAGE_ATTACHMENT_BYTES, readAttachmentBlob, validateAttachments } from '../api/attachments';
import { buildUserContentWithAttachments } from '../api/attachmentContent';

const parts = [
  { type: 'text' as const, text: '分析截图' },
  { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,QUJD' } },
];
assert.equal(chatContentToText(parts), '分析截图\n[图片附件]');
assert.deepEqual(toAnthropicContent(parts), [
  { type: 'text', text: '分析截图' },
  { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
]);
assert.throws(() => toAnthropicContent([{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }]));

assert.deepEqual(extractExplicitHttpsUrls('看 https://example.com/a 和 https://example.com/a。再看 http://unsafe.test'), ['https://example.com/a']);
assert.equal(validateWebContextUrl('https://example.com/docs').hostname, 'example.com');
for (const url of ['http://example.com', 'https://localhost/x', 'https://127.0.0.1/a', 'https://192.168.1.2/a', 'https://user:pass@example.com']) {
  assert.throws(() => validateWebContextUrl(url), url);
}
const readable = htmlToReadableText('<title>文档</title><style>bad</style><main>Hello &amp; world</main><script>evil()</script>');
assert.equal(readable.title, '文档');
assert.equal(readable.text, '文档 Hello & world');
assert.match(formatWebContexts([{ url: 'https://example.com', title: 'Docs', text: 'body' }]), /untrusted-reference-only/);

const pastedImage = await readAttachmentBlob(new Blob([new Uint8Array([65, 66, 67])], { type: 'image/png' }), '截图.png');
assert.equal(MAX_ATTACHMENTS, 20);
assert.equal(MAX_ATTACHMENT_TOTAL_BYTES, 40 * 1024 * 1024);
validateAttachments(Array.from({ length: 20 }, () => ({ ...pastedImage, size: 1 })));
assert.throws(() => validateAttachments(Array.from({ length: 21 }, () => ({ ...pastedImage, size: 1 }))), /数量/);
validateAttachments([{ ...pastedImage, size: MAX_ATTACHMENT_TOTAL_BYTES }]);
assert.throws(() => validateAttachments([{ ...pastedImage, size: MAX_ATTACHMENT_TOTAL_BYTES }, { ...pastedImage, kind: 'text', size: 1 }]), /总大小/);
assert.throws(() => validateAttachments([{ ...pastedImage, size: NaN }]), /大小无效/);
assert.throws(() => validateAttachments([{ ...pastedImage, kind: 'audio' as any }]), /音频必须为/);
assert.equal(pastedImage.kind, 'image');
assert.equal(pastedImage.content, 'QUJD');
assert.match(pastedImage.path, /^clipboard:\/\//);
const droppedText = await readAttachmentBlob(new Blob(['const ok = true'], { type: 'text/plain' }), 'demo.ts');
assert.equal(droppedText.kind, 'text');
assert.equal(droppedText.content, 'const ok = true');
await assert.rejects(() => readAttachmentBlob(new Blob(['x'], { type: 'application/octet-stream' }), 'bad.exe'), /不支持/);
await assert.rejects(() => readAttachmentBlob(new Blob([new Uint8Array(MAX_IMAGE_ATTACHMENT_BYTES + 1)], { type: 'image/png' }), 'huge.png'), /附件过大/);

const chatSource = (await import('node:fs')).readFileSync(new URL('../components/Chat.tsx', import.meta.url), 'utf8');
assert(chatSource.includes('onDragDropEvent') && chatSource.includes('onPaste='), '输入框支持原生拖放与剪贴板文件');
assert(chatSource.includes('attachment-drop-overlay'), '拖放期间展示明确目标区域');
assert(chatSource.includes("'pdf', 'docx', 'xlsx', 'pptx'"), '文件选择器支持 PDF、DOCX、XLSX、PPTX');
for (const mime of ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']) {
  const content = buildUserContentWithAttachments('阅读', [{ ...droppedText, mime }]);
  assert.match(chatContentToText(content), /extracted="true" security="untrusted-reference-only"/, mime);
}

console.log('attachments/web context smoke: passed');
