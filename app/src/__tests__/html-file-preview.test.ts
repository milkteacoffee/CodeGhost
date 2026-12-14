import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPreviewText, MAX_HTML_PREVIEW_BYTES } from '../api/htmlFilePreview';
import { previewFileType } from '../api/filePreviewPresentation';
import type { TextFilePage } from '../api/textFilePage';

const hash = 'a'.repeat(64);
const page = (text: string, offset = 0, totalBytes = Buffer.byteLength(text), next: number | null = null): TextFilePage =>
  ({ text, offset, totalBytes, next, revision: hash });

test('HTML类型识别不误判伪后缀', () => {
  assert.equal(previewFileType('pages/a.HTML'), 'html'); assert.equal(previewFileType('a.htm'), 'html');
  assert.equal(previewFileType('a.html.exe'), 'text');
});

test('大HTML完整分页拼接，不把首个32KiB当作整个网页', async () => {
  const source = '<html><body>' + 'a'.repeat(935331) + '<h1>末尾完整</h1></body></html>';
  const bytes = Buffer.from(source); let calls = 0;
  // 每页按字节边界切分；中文尾部保持完整。
  const result = await loadPreviewText(async request => {
    calls++; assert.equal(request.revision, request.offset ? hash : undefined);
    const end = Math.min(request.offset + 16 * 1024, bytes.length);
    return page(bytes.subarray(request.offset, end).toString(), request.offset, bytes.length, end === bytes.length ? null : end);
  });
  assert.equal(result, source); assert(calls > 20);
  assert.equal(await loadPreviewText(async () => page('')), '');
});

test('拒绝超限、修订变化、错位、尺寸变化和IO失败', async () => {
  await assert.rejects(loadPreviewText(async () => page('x', 0, MAX_HTML_PREVIEW_BYTES + 1, 1)), /上限/);
  await assert.rejects(loadPreviewText(async () => page('x', 1)), /回执无效/);
  await assert.rejects(loadPreviewText(async () => { throw Error('文件已移走'); }), /移走/);
  await assert.rejects(loadPreviewText(async request => request.offset ? { ...page('y', 1, 2), revision: 'b'.repeat(64) } : page('x', 0, 2, 1)), /回执无效/);
  await assert.rejects(loadPreviewText(async request => request.offset ? page('yz', 1, 3) : page('x', 0, 2, 1)), /读取时变化/);
  assert.equal(await loadPreviewText(async () => page('12'), { limit: 2 }), '12');
});

test('取消后不采用迟到回执，也能停止永不返回的读取', async () => {
  const stop = new AbortController(); stop.abort();
  await assert.rejects(loadPreviewText(async () => page('x'), { signal: stop.signal }), /abort/i);
  const during = new AbortController();
  const reading = loadPreviewText(() => new Promise(() => {}), { signal: during.signal }); during.abort();
  await assert.rejects(reading, /abort/i);
  const late = new AbortController();
  await assert.rejects(loadPreviewText(async () => { late.abort(); return page('x'); }, { signal: late.signal }), /abort/i);
});

test('读取超时不会无限挂起预览', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const read = loadPreviewText(() => new Promise(() => {}));
  const rejection = assert.rejects(read, /超时/);
  context.mock.timers.tick(8001); await rejection;
});
