import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeVoiceWav, startBrowserVoiceRecording } from '../api/voiceRecording';
import { prepareVoiceTranscription, transcribeVoice } from '../api/voiceTranscription';
import { validateAudioAttachment } from '../api/audioAttachments';
import { GENERATION_PRESETS, saveGenerationEndpoints } from '../api/generation/registry';
import { modelEgressTransport, assertModelEgress } from '../api/dataFlow';
import { persistentStorage } from '../api/persistentKv';
import { installPersistentKvFixture } from './persistent-kv-fixture';
import { cancelVoiceTranscription, watchVoiceCancellation } from '../api/voiceCancellation';

const memory = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) },
  window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI_INTERNALS__: { invoke: async (command: string) => {
    if (command === 'get_api_key') return 'synthetic-voice-key'; throw Error('Unexpected synthetic command ' + command);
  } } },
});
installPersistentKvFixture();
const pcm = () => new Float32Array(4800).map((_, index) => Math.sin(index / 20) * .5);
const audio = () => encodeVoiceWav([pcm()], 48000);
const endpoint = { ...GENERATION_PRESETS.find(item => item.id === 'openai-transcription')!, id: 'voice-fixture',
  baseUrl: 'http://127.0.0.1:19999/v1', models: ['synthetic-asr'], enabled: true };
let requests = 0;
globalThis.fetch = async (url, init) => {
  assert.match(String(url), /^http:\/\/127\.0\.0\.1:19999\//); requests++;
  init?.signal?.throwIfAborted(); return Response.json({ text: '这是合成语音草稿' });
};

test('WAV按16kHz单声道PCM16编码，值钳制且拒绝空／过短／超限', () => {
  const source = audio(); assert.equal(validateAudioAttachment(source), 'wav');
  const bytes = Buffer.from(source.content, 'base64'); assert.equal(bytes.length, 3244);
  assert.equal(bytes.readUInt32LE(24), 16000); assert.equal(bytes.readUInt32LE(40), 3200);
  const clipped = Buffer.from(encodeVoiceWav([new Float32Array(1600).fill(2)], 16000).content, 'base64');
  assert.equal(clipped.readInt16LE(44), 32767);
  for (const [data, rate] of [[[], 16000], [[new Float32Array(1)], 48000], [[pcm()], 8000], [[pcm()], NaN], [[new Float32Array(960001)], 16000]] as Array<[Float32Array[], number]>) {
    assert.throws(() => encodeVoiceWav(data, rate), /录音/);
  }
});
test('ASR明确端点快照，配置或音频改变、取消均不发送；成功只返回草稿文字', async () => {
  saveGenerationEndpoints([endpoint]); requests = 0;
  const approval = await prepareVoiceTranscription(audio()); assert.equal(requests, 0); assert.match(approval.summary, /127\.0\.0\.1/);
  saveGenerationEndpoints([{ ...endpoint, models: ['changed'] }]);
  await assert.rejects(transcribeVoice(audio(), approval.expected), /配置已变化/); assert.equal(requests, 0);
  saveGenerationEndpoints([endpoint]);
  const altered = encodeVoiceWav([new Float32Array(4800).fill(.1)], 48000);
  await assert.rejects(transcribeVoice(altered, approval.expected), /配置已变化/);
  await assert.rejects(transcribeVoice(audio(), ''), /配置已变化/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(transcribeVoice(audio(), approval.expected, controller.signal)); assert.equal(requests, 0);
  assert.equal(await transcribeVoice(audio(), approval.expected), '这是合成语音草稿'); assert.equal(requests, 1);
  saveGenerationEndpoints([]); await assert.rejects(prepareVoiceTranscription(audio()), /未配置独立 ASR/);
});
test('模型出站限制保留旧值、损坏值保守拦截、CAS拒绝跨窗覆盖', async () => {
  const key = 'codeghost.model-egress.v1';
  for (const value of ['local-only', 'damaged']) {
    persistentStorage.setItem(key, value); const current = await modelEgressTransport.load();
    assert.equal(current.enabled, true); assert.throws(() => assertModelEgress('https://remote.invalid'), /安全与权限/);
    assert.doesNotThrow(() => assertModelEgress('http://127.0.0.1:11434'));
    const saved = await modelEgressTransport.save(false, current); assert.equal(saved.enabled, false);
    await assert.rejects(modelEgressTransport.save(true, current), /其他窗口/);
  }
  persistentStorage.removeItem(key); assert.equal((await modelEgressTransport.load()).enabled, false);
  await assert.rejects(modelEgressTransport.save('bad' as unknown as boolean, { enabled: false, revision: null }), /格式无效/);
});
test('麦克风未支持／拒绝／取消后迟到授权不遗留音轨', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    await assert.rejects(startBrowserVoiceRecording(new AbortController().signal, () => {}, () => {}), /无法访问麦克风/);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => { throw Error('permission denied'); } } } });
    await assert.rejects(startBrowserVoiceRecording(new AbortController().signal, () => {}, () => {}), /permission denied/);
    let release!: (value: unknown) => void, stopped = 0;
    const media = new Promise(resolve => { release = resolve; });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => media } } });
    const controller = new AbortController();
    const pending = startBrowserVoiceRecording(controller.signal, () => {}, () => {}); controller.abort();
    await assert.rejects(pending); release({ getTracks: () => [{ stop: () => stopped++ }] });
    await Promise.resolve(); assert.equal(stopped, 1);
  } finally { if (original) Object.defineProperty(globalThis, 'navigator', original); }
});
test('跨CLI取消只匹配自己的UUID，关闭观察器清除标记且坏状态保守中止', async () => {
  const first = '11111111-1111-4111-8111-111111111111', second = '22222222-2222-4222-8222-222222222222';
  assert.throws(() => cancelVoiceTranscription('../arbitrary'), /身份无效/);
  await assert.rejects(watchVoiceCancellation('bad'), /身份无效/);
  const a = await watchVoiceCancellation(first), b = await watchVoiceCancellation(second);
  cancelVoiceTranscription(first);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(a.signal.aborted, true); assert.equal(b.signal.aborted, false);
  a.close(); b.close();
  const c = await watchVoiceCancellation(first); assert.equal(c.signal.aborted, false); c.close();
  persistentStorage.setItem('codeghost.voice-cancel.v1', '{}');
  const d = await watchVoiceCancellation(first); assert.equal(d.signal.aborted, true);
  persistentStorage.setItem('codeghost.voice-cancel.v1', '[]'); d.close();
});
test('本地采集成功、停止、取消、60秒上限和音频上下文失败均释放设备', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  let stopped = 0, closed = 0, levels = 0, limited = 0, resumeFail = false;
  let processAudio: ((event: unknown) => void) | undefined;
  class Context {
    sampleRate = 16000; destination = {};
    async resume() { if (resumeFail) throw Error('synthetic audio context failure'); }
    async close() { closed++; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createGain() { return { gain: { value: 0 }, connect() {} }; }
    createScriptProcessor() { return { set onaudioprocess(value: typeof processAudio) { processAudio = value; }, disconnect() {}, connect() {} }; }
  }
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => stopped++ }] }) } } });
    Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: Context });
    const frame = { inputBuffer: { getChannelData: () => new Float32Array(4096).fill(.25) } };
    const controller = new AbortController();
    const recording = await startBrowserVoiceRecording(controller.signal, level => { assert.ok(level >= 0 && level <= 1); levels++; }, () => limited++);
    processAudio?.(frame); const source = await recording.stop();
    assert.equal(validateAudioAttachment(source), 'wav'); assert.equal(stopped, 1); assert.equal(closed, 1);
    recording.cancel(); controller.abort(); assert.equal(stopped, 1);
    const next = new AbortController(); await startBrowserVoiceRecording(next.signal, () => {}, () => limited++); next.abort();
    assert.equal(stopped, 2); assert.equal(closed, 2);
    const capped = await startBrowserVoiceRecording(new AbortController().signal, () => {}, () => limited++);
    for (let index = 0; index < 240; index++) processAudio?.(frame);
    assert.equal(limited, 1); assert.equal((await capped.stop()).size, 1_920_044);
    assert.equal(levels, 1); resumeFail = true;
    await assert.rejects(startBrowserVoiceRecording(new AbortController().signal, () => {}, () => {}), /audio context failure/);
    assert.equal(stopped, 4); assert.equal(closed, 4);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    if (originalContext) Object.defineProperty(globalThis, 'AudioContext', originalContext); else Reflect.deleteProperty(globalThis, 'AudioContext');
  }
});
