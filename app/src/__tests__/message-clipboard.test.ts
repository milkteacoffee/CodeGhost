import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipboardMessageHtml, parseClipboardMessage, copyMessageContent, configureClipboardTransport, readMessageClipboard, requestComposerPaste, COMPOSER_PASTE_EVENT } from '../api/messageClipboard';
import type { AttachmentData } from '../api/attachments';

const image: AttachmentData = { name: '图片.png', path: 'clipboard://original', kind: 'image', mime: 'image/png', size: 3, content: 'AQID', preview: 'data:image/jpeg;base64,BAUG' };
const text: AttachmentData = { name: '代码.ts', path: 'clipboard://text', kind: 'text', mime: 'text/plain', size: 6, content: '中文' };
const message = { version: 1 as const, text: '解释 **代码**\n<script>保留文字</script>', attachments: [image, { ...image, name: '另一张.png' }, text] };

test('复制图文消息保留多个原图和文本附件，HTML安全转义且不重复嵌入预览', () => {
  const html = clipboardMessageHtml(message), pasted = parseClipboardMessage(html)!;
  assert.equal(pasted.text, message.text); assert.equal(pasted.attachments.length, 3);
  assert.deepEqual(pasted.attachments.map(item => [item.name, item.content, item.size]), message.attachments.map(item => [item.name, item.content, item.size]));
  assert.ok(pasted.attachments.every(item => item.path.startsWith('clipboard://') && item.path !== 'clipboard://original'));
  assert.equal(html.includes('<script>'), false); assert.equal(html.includes('BAUG'), false);
  assert.equal(parseClipboardMessage('<img src="https://example.invalid/track.png">'), undefined);
  assert.equal(clipboardMessageHtml(message).includes('https://'), false);
});

test('草稿原图优先，历史资源按引用读取；旧记录仅有预览明确返回降级信息', async () => {
  const copies: Array<{ text: string; html: string }> = [];
  const dispose = configureClipboardTransport({ write: async (text, html) => { copies.push({ text, html }); }, read: async () => ({ text: '粘贴文字', html: '', files: [] }) });
  try {
    const copied = await copyMessageContent('草稿', [image], async () => { throw new Error('不应还原已有原图'); });
    assert.equal(copied.previews, 0); assert.equal(parseClipboardMessage(copies[0].html)!.attachments[0].content, 'AQID');
    assert.equal((await readMessageClipboard()).text, '粘贴文字');
    await copyMessageContent('历史', [{ name: image.name, kind: 'image', size: 3, resourceId: 'fixture' }], async () => image);
    assert.equal(parseClipboardMessage(copies[1].html)!.attachments[0].content, 'AQID');
    const preview = await copyMessageContent('旧记录', [{ name: image.name, kind: 'image', size: 300, preview: image.preview }]);
    assert.equal(preview.previews, 1); assert.equal(parseClipboardMessage(copies[2].html)!.attachments[0].size, 3);
    await assert.rejects(copyMessageContent('资源丢失', [{ name: image.name, kind: 'image', size: 300 }]), /旧记录/);
    assert.equal(copies.length, 3, '资源丢失不能只复制文字并冒充成功');
    await copyMessageContent('![外链](https://example.invalid/image.png)'); assert.equal(copies[3].html, '', '仅保留链接，不自动下载');
  } finally { dispose(); }
});

test('剪贴板拒绝权限时显式失败，调用方可保留原稿；传输清理不误删较新的宿主', async () => {
  const old = configureClipboardTransport({ write: async () => {}, read: async () => ({ text: '', html: '', files: [] }) });
  const current = configureClipboardTransport({ write: async () => { throw new Error('权限拒绝'); }, read: async () => { throw new Error('权限拒绝'); } });
  old(); await assert.rejects(copyMessageContent('保留原稿'), /权限拒绝/); await assert.rejects(readMessageClipboard(), /权限拒绝/); current();
});

test('伪大小、非法类型、缺图和超限消息拒绝，外部HTML不执行、不读取路径', () => {
  const invalid = (attachments: unknown[], extra = {}) => `<div data-codeghost-message-v1="${encodeURIComponent(JSON.stringify({ version: 1, text: 'fixture', attachments, ...extra }))}"></div>`;
  for (const input of [invalid([null]), invalid([], { version: 2 }), invalid([], { text: null }),
    invalid([{ ...image, kind: 'outside' }]), invalid([{ ...text, size: 99 }]), invalid([{ ...text, content: null }]),
    invalid(Array.from({ length: 21 }, () => text)), invalid([], { text: 'a'.repeat(1024 * 1024 + 1) }),
    invalid([image]), '<i data-codeghost-message-v1="%invalid"></i>', '<i>codeghost-message-v1</i>']) assert.throws(() => parseClipboardMessage(input));
  const html = clipboardMessageHtml({ version: 1, text: '', attachments: [image] });
  assert.throws(() => parseClipboardMessage(html.replace('AQID', 'A===')));
  assert.throws(() => parseClipboardMessage(html.replace('AQID', 'AQI=')));
  assert.throws(() => parseClipboardMessage(html.replace('data:image/png', 'data:image/svg+xml')));
  assert.equal(parseClipboardMessage(clipboardMessageHtml({ version: 1, text: '', attachments: Array.from({ length: 20 }, () => image) }))!.attachments.length, 20);
});

test('浏览器剪贴板能力检测、纯文字降级、图文写入与多图读取使用同一协议', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const clipboardItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  const install = (clipboard?: unknown) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard } });
  try {
    install(); await assert.rejects(copyMessageContent('文字'), /不可用/); await assert.rejects(readMessageClipboard(), /不可用/);
    let written = '';
    install({ writeText: async (text: string) => { written = text; }, readText: async () => '系统文字' });
    await copyMessageContent('纯文字'); assert.equal(written, '纯文字'); assert.equal((await readMessageClipboard()).text, '系统文字');
    await assert.rejects(copyMessageContent('图文', [image]), /不支持图文/);
    const items: Array<Record<string, Blob>> = [];
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: class { constructor(value: Record<string, Blob>) { items.push(value); } } });
    install({ write: async () => {}, read: async () => [{ types: ['text/plain', 'text/html', 'image/png'],
      getType: async (type: string) => new Blob([type === 'text/plain' ? '正文' : type === 'text/html' ? '<b>正文</b>' : new Uint8Array([1, 2, 3])], { type }) }] });
    await copyMessageContent('图文', [image]); assert.equal(await items[0]['text/plain'].text(), '图文');
    assert.equal(parseClipboardMessage(await items[0]['text/html'].text())!.attachments[0].content, 'AQID');
    const pasted = await readMessageClipboard(); assert.equal(pasted.text, '正文'); assert.equal(pasted.html, '<b>正文</b>'); assert.equal(pasted.files.length, 1);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous); else Reflect.deleteProperty(globalThis, 'navigator');
    if (clipboardItem) Object.defineProperty(globalThis, 'ClipboardItem', clipboardItem); else Reflect.deleteProperty(globalThis, 'ClipboardItem');
  }
});

test('右键粘贴仅请求当前输入区回填，不发送模型请求', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window'); let type = '';
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { dispatchEvent: (event: Event) => { type = event.type; return true; } } });
  try { requestComposerPaste(); assert.equal(type, COMPOSER_PASTE_EVENT); }
  finally { if (previous) Object.defineProperty(globalThis, 'window', previous); else Reflect.deleteProperty(globalThis, 'window'); }
});
