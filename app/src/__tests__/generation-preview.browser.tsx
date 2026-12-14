import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GenerationStudioPreview } from '../components/GenerationStudioPreview';
import { TaskArtifacts } from '../components/TaskArtifacts';
import { studioArtifacts } from '../api/generation/studio';
import type { StudioOutcome } from '../api/generation/studioController';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import '../design.css';
import '../components/generation-studio.css';

const query = new URLSearchParams(location.search);
if (query.has('no-observer')) { Object.defineProperty(window, 'IntersectionObserver', { value: undefined }); }
const fixture = { created: [] as string[], revoked: [] as string[], calls: [] as Record<string, unknown>[],
  tamper: false, revealFailure: false, readDelay: 0, bytes: new Uint8Array(), outcome: undefined as StudioOutcome | undefined };
const createUrl = URL.createObjectURL.bind(URL);
const revokeUrl = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = blob => { const url = createUrl(blob); fixture.created.push(url); return url; };
URL.revokeObjectURL = url => { fixture.revoked.push(url); revokeUrl(url); };
const base64 = (bytes: Uint8Array) => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
const native = async (command: string, args: Record<string, unknown> = {}) => {
  fixture.calls.push({ command, ...args });
  if (command === 'read_workspace_attachment') {
    if (query.get('failure') === 'read') { throw new Error('synthetic read failure'); }
    return { kind: 'audio', path: args.path, name: 'preview.wav', mime: 'audio/wav',
      size: fixture.bytes.length, content: base64(fixture.bytes) };
  }
  if (command === 'read_generated_video_preview') {
    if (fixture.readDelay) { await new Promise(resolve => setTimeout(resolve, fixture.readDelay)); }
    const bytes = fixture.tamper ? new Uint8Array(fixture.bytes.length).fill(1) : fixture.bytes;
    return { mime: 'video/webm', size: bytes.length, content: base64(bytes) };
  }
  if (command === 'reveal_artifact_file') {
    if (fixture.revealFailure) { throw new Error('synthetic-private-path-must-not-be-shown'); }
    return 'opened';
  }
  throw new Error('Unexpected media fixture IPC: ' + command);
};
Object.assign(window, { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(native) },
  __previewFixture: fixture });

function waveSample() {
  const samples = 8000;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset);
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, samples, true); view.setUint32(28, samples * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index++) {
    view.setInt16(44 + index * 2, Math.round(Math.sin(index / samples * Math.PI * 440 * 2) * 1200), true);
  }
  return bytes;
}

async function videoSample() {
  const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
  const drawing = canvas.getContext('2d')!;
  drawing.fillStyle = '#274f75'; drawing.fillRect(0, 0, 320, 180);
  drawing.fillStyle = '#b8ebdc'; drawing.fillRect(60, 40, 200, 100);
  const webp = Uint8Array.from(atob(canvas.toDataURL('image/webp', 0.8).split(',')[1]), value => value.charCodeAt(0));
  const view = new DataView(webp.buffer);
  let frame: Uint8Array | undefined;
  for (let offset = 12; offset + 8 < webp.length;) {
    const length = view.getUint32(offset + 4, true);
    if (new TextDecoder().decode(webp.subarray(offset, offset + 4)) === 'VP8 ') {
      frame = webp.subarray(offset + 8, offset + 8 + length); break;
    }
    offset += 8 + length + length % 2;
  }
  if (!frame) { throw new Error('合成夹具缺少浏览器编码的VP8关键帧'); }
  const join = (...parts: Uint8Array[]) => {
    const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0; parts.forEach(part => { result.set(part, offset); offset += part.length; }); return result;
  };
  const integer = (value: number) => {
    const bytes: number[] = []; do { bytes.unshift(value % 256); value = Math.floor(value / 256); } while (value);
    return new Uint8Array(bytes);
  };
  const element = (id: number, bytes: Uint8Array) => {
    const width = Math.ceil(Math.log2(bytes.length + 2) / 7) || 1;
    const size = new Uint8Array(width); let remaining = bytes.length;
    for (let offset = width - 1; offset >= 0; offset--) { size[offset] = remaining % 256; remaining = Math.floor(remaining / 256); }
    size[0] |= 1 << (8 - width); return join(integer(id), size, bytes);
  };
  const number = (id: number, value: number) => element(id, integer(value));
  const text = (id: number, value: string) => element(id, new TextEncoder().encode(value));
  const duration = new Uint8Array(8); new DataView(duration.buffer).setFloat64(0, 1000);
  const header = element(0x1a45dfa3, join(number(0x4286, 1), number(0x42f7, 1), number(0x42f2, 4),
    number(0x42f3, 8), text(0x4282, 'webm'), number(0x4287, 2), number(0x4285, 2)));
  const info = element(0x1549a966, join(number(0x2ad7b1, 1000000), text(0x4d80, 'CodeGhost-fixture'),
    text(0x5741, 'CodeGhost-fixture'), element(0x4489, duration)));
  const tracks = element(0x1654ae6b, element(0xae, join(number(0xd7, 1), number(0x73c5, 1), number(0x83, 1),
    text(0x86, 'V_VP8'), number(0x23e383, 500000000), element(0xe0, join(number(0xb0, 320), number(0xba, 180))))));
  const block = (time: number) => element(0xa3, join(new Uint8Array([0x81, time >> 8, time & 255, 0x80]), frame!));
  const cluster = element(0x1f43b675, join(number(0xe7, 0), block(0), block(500)));
  return join(header, element(0x18538067, join(info, tracks, cluster)));
}

async function sampleOutcome(): Promise<StudioOutcome> {
  const video = query.get('kind') === 'video';
  fixture.bytes = query.get('failure') === 'decode' ? new Uint8Array([1, 2, 3, 4])
    : video ? await videoSample() : waveSample();
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', fixture.bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const artifact = { path: video ? 'assets/preview.webm' : 'assets/preview.wav', kind: video ? 'video' as const : 'audio-speech' as const,
    mime: video ? 'video/webm' : 'audio/wav', bytes: fixture.bytes.length, sha256,
    endpointId: 'synthetic-preview', model: 'synthetic-preview', prompt: '合成本地媒体预览样本', costBasis: 'unknown' as const };
  return { id: 'synthetic-outcome', prompt: artifact.prompt, workspacePath: 'D:/synthetic', result: { success: true,
    result: { succeeded: [artifact], failed: [], summary: '合成本地文件，仅验证预览，不代表真实模型生成。', notice: '' } } };
}

export function Fixture() {
  const [outcome, setOutcome] = useState<StudioOutcome>();
  const [error, setError] = useState('');
  const [active, setActive] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    void sampleOutcome().then(value => { fixture.outcome = value; setOutcome(value); }).catch(error => setError(String(error)));
  }, []);
  return <div className="generation-studio" style={{ padding: 28, overflow: 'auto' }}>
    <h1>本地媒体预览合成夹具</h1>
    <button className="btn" onClick={() => setActive(value => !value)}>{active ? '暂停页面预览' : '恢复页面预览'}</button>
    <button className="btn" onClick={() => setRevision(value => value + 1)}>重新读取预览</button>
    <button className="btn" onClick={() => setOutcome(value => value?.result.result ? { ...value,
      result: { ...value.result, result: { ...value.result.result, succeeded: [...value.result.result.succeeded,
        { ...value.result.result.succeeded[0], path: 'assets/second.wav' }] } } } : value)}>附加第二份素材</button>
    {error && <p role="alert">{error}</p>}
    {outcome && <div>{query.has('inline') ? active && <TaskArtifacts key={revision} artifacts={studioArtifacts(outcome.result)}
      workspacePath={outcome.workspacePath} inlineGenerated /> : <GenerationStudioPreview key={revision} outcome={outcome} active={active} />}</div>}
  </div>;
}
const host = document.createElement('div'); host.id = 'app'; document.body.append(host);
createRoot(host).render(<Fixture />);
