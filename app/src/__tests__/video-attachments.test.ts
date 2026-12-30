import assert from 'node:assert/strict';
import { buildUserContentWithAttachments, buildVideoContentParts, collectAudioInputs, withImageLabels } from '../api/attachmentContent';
import { MAX_VIDEO_ATTACHMENT_BYTES, readAttachment, readAttachmentBlob, validateAttachments, type AttachmentData } from '../api/attachments';

const video: AttachmentData = { name: 'clip.mp4', path: 'D:/fixture/clip.mp4', kind: 'video', mime: 'video/mp4', content: '', size: 90 * 1024 * 1024,
  durationMs: 15000, totalFrames: 15, notice: '这是从15秒视频均匀抽取的8帧（省略7帧，含首尾）。帧间发生的变化不可见；音轨未转写。',
  frames: Array.from({ length: 8 }, (_, index) => ({ content: '/9j/2Q==', mime: 'image/jpeg', size: 4, timestampMs: index * 2000, frameIndex: index * 2 })) };
validateAttachments([video]);
assert.throws(() => validateAttachments([{ ...video, size: MAX_VIDEO_ATTACHMENT_BYTES + 1 }]), /100 MiB/);
assert.throws(() => validateAttachments([{ ...video, frames: [] }]), /不完整/);
assert.throws(() => validateAttachments([{ ...video, notice: undefined }]), /不完整/);
assert.throws(() => validateAttachments([{ ...video, frames: video.frames!.slice(1) }]), /首尾/);
assert.throws(() => validateAttachments([{ ...video, frames: [...video.frames!.slice(0, -1), video.frames![0]] }]), /顺序/);
assert.throws(() => validateAttachments([{ ...video, frames: video.frames!.map(frame => ({ ...frame, mime: 'text/html' })) }]), /关键帧无效/);
assert.throws(() => validateAttachments([{ ...video, frames: video.frames!.map(frame => ({ ...frame, content: 'invalid' })) }]), /字节数不符/);
assert.throws(() => validateAttachments([{ ...video, frames: video.frames!.map(frame => ({ ...frame, content: 'AAAA' })) }]), /字节数不符/);
const model = buildVideoContentParts([video]);
assert.ok(Array.isArray(model));
assert.equal(model.filter(part => part.type === 'image_url').length, 8);
assert.match(JSON.stringify(model), /均匀抽取的8帧.*帧间发生的变化不可见/);
assert.match(JSON.stringify(model), /视频帧 15\/15/);
assert.ok(!JSON.stringify(model).includes('video/mp4'), '不得把视频原文件发给模型');
const image: AttachmentData = { name: 'image.png', path: 'image.png', kind: 'image', mime: 'image/png', size: 1, content: 'AA==' };
assert.deepEqual(buildVideoContentParts([image]), []);
assert.deepEqual(buildVideoContentParts([]), []);
const [a, b] = withImageLabels([image, { ...image, content: 'AQ==' }]);
const doc: AttachmentData = { name: 'x.txt', path: 'x.txt', kind: 'text', mime: 'text/plain', size: 3, content: 'doc' };
const ordered = buildUserContentWithAttachments('按图 B 改图 A', [b, doc, video, a]);
assert.ok(Array.isArray(ordered));
assert.deepEqual(ordered.slice(0, 3), [{ type: 'text', text: '按图 B 改图 A' }, { type: 'text', text: '[图 B]' },
  { type: 'image_url', image_url: { url: 'data:image/png;base64,AQ==' } }]);
assert.match(JSON.stringify(ordered[3]), /untrusted-reference-only.*doc/);
assert.deepEqual(ordered.slice(4, -2), model);
assert.deepEqual(ordered.slice(-2), [{ type: 'text', text: '[图 A]' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }]);
assert.deepEqual(withImageLabels([b, b, { ...a, imageLabel: 'not-a-label' }]).map(item => item.imageLabel), ['B', 'A', 'C']);
assert.match(String(buildUserContentWithAttachments('问', [doc])), /doc[\s\S]*---\n\n问$/);
await assert.rejects(() => readAttachmentBlob(new Blob(['video'], { type: 'video/mp4' }), 'clip.mp4'), /本机 ffmpeg/);
const wave = Buffer.alloc(48); wave.write('RIFF'); wave.write('WAVE', 8);
const audio: AttachmentData = { name: 'clip.mp4.audio.wav', path: `${video.path}#audio:0`, kind: 'audio',
  mime: 'audio/wav', size: wave.length, content: wave.toString('base64'), transcriptionOnly: true };
const withAudio: AttachmentData = { ...video, audio };
validateAttachments([withAudio]);
assert.deepEqual(collectAudioInputs([image, video, withAudio, audio]), [audio, audio]);
assert.ok(!JSON.stringify(buildVideoContentParts([withAudio])).includes(audio.content), '关键帧消息不能直接夹带音轨');
assert.throws(() => validateAttachments([{ ...video, audio: { ...audio, transcriptionOnly: undefined } }]), /独立ASR/);
assert.throws(() => validateAttachments([{ ...video, audio: { ...audio, audio } }]), /不得嵌套/);
assert.throws(() => validateAttachments([{ ...video, audio: { ...audio, content: 'invalid' } }]), /base64/);
const largeAudioBytes = Buffer.alloc(25 * 1024 * 1024); wave.copy(largeAudioBytes);
const largeAudio = { ...audio, size: largeAudioBytes.length, content: largeAudioBytes.toString('base64') };
assert.throws(() => validateAttachments([{ ...video, audio: largeAudio }, { ...video, audio: largeAudio }]), /40 MiB/);
let nativeError = false; let audioMismatch = false;
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: { includeAudio: boolean }) => {
  assert.equal(command, 'read_video_attachment');
  if (nativeError) throw new Error('无法解析该视频，请安装 ffmpeg');
  assert.equal(typeof args.includeAudio, 'boolean');
  return args.includeAudio !== audioMismatch ? withAudio : video;
} } } });
assert.equal((await readAttachment('clip.mp4')).kind, 'video');
assert.equal((await readAttachment('clip.mp4', true)).audio, audio);
audioMismatch = true;
await assert.rejects(() => readAttachment('clip.mp4', true), /本次选择不符/);
await assert.rejects(() => readAttachment('clip.mp4'), /本次选择不符/);
nativeError = true;
await assert.rejects(() => readAttachment('clip.webm'), /ffmpeg/);
console.log('PASS 视频抽帧协议/首尾/时刻/省略声明/原文件与发送预算/模型多图输入（IPC Mock，未真实解码视频）');
