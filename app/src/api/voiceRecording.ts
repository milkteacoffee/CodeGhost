import type { AttachmentData } from './attachments';
import { abortable } from './requestDeadline';

export const VOICE_MAX_SECONDS = 60;
export const VOICE_SAMPLE_RATE = 16_000;
export interface VoiceRecording { stop(): Promise<AttachmentData>; cancel(): void }
export type StartVoiceRecording = (signal: AbortSignal, level: (value: number) => void, limit: () => void) => Promise<VoiceRecording>;

/** 单声道PCM16 WAV；按采样区间平均降采样，字节数与头部保持一致。 */
export function encodeVoiceWav(chunks: Float32Array[], sampleRate: number): AttachmentData {
  const samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (!Number.isFinite(sampleRate) || sampleRate < VOICE_SAMPLE_RATE || sampleRate > 192_000
    || samples < sampleRate / 10 || samples > sampleRate * VOICE_MAX_SECONDS) throw new Error('录音为空、过短或超出60秒');
  const input = new Float32Array(samples);
  let offset = 0; for (const chunk of chunks) { input.set(chunk, offset); offset += chunk.length; }
  const count = Math.floor(samples * VOICE_SAMPLE_RATE / sampleRate);
  const bytes = new Uint8Array(44 + count * 2), view = new DataView(bytes.buffer);
  const label = (at: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
  label(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); label(8, 'WAVE'); label(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_SAMPLE_RATE, true); view.setUint32(28, VOICE_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); label(36, 'data'); view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * sampleRate / VOICE_SAMPLE_RATE), end = Math.floor((i + 1) * sampleRate / VOICE_SAMPLE_RATE);
    let value = 0; for (let j = start; j < end; j++) value += input[j];
    value = Math.max(-1, Math.min(1, value / (end - start)));
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { name: '语音输入.wav', path: '', kind: 'audio', mime: 'audio/wav', size: bytes.length, content: btoa(binary) };
}

export const startBrowserVoiceRecording: StartVoiceRecording = async (signal, onLevel, onLimit) => {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前环境无法访问麦克风，请检查系统麦克风权限');
  signal.throwIfAborted();
  const acquiring = navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  // 用户取消权限弹框后仍可能迟到授权，迟到音轨也必须立即释放。
  void acquiring.then(stream => { if (signal.aborted) stream.getTracks().forEach(track => track.stop()); }, () => undefined);
  const stream = await abortable(acquiring, signal);
  let context: AudioContext | undefined, processor: ScriptProcessorNode | undefined, source: MediaStreamAudioSourceNode | undefined;
  const chunks: Float32Array[] = []; let total = 0, closed = false;
  const cancel = () => {
    if (closed) return; closed = true;
    stream.getTracks().forEach(track => track.stop());
    if (processor) { processor.onaudioprocess = null; processor.disconnect(); }
    source?.disconnect(); if (context) void context.close().catch(() => undefined);
    signal.removeEventListener('abort', cancel);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted(); context = new AudioContext(); await abortable(context.resume(), signal);
    signal.throwIfAborted(); source = context.createMediaStreamSource(stream);
    // 有界本地采集，兼容WebView2，不将麦克风回放到扬声器。
    processor = context.createScriptProcessor(4096, 1, 1);
    const mute = context.createGain(); mute.gain.value = 0;
    source.connect(processor); processor.connect(mute); mute.connect(context.destination);
    const sampleRate = context.sampleRate;
    processor.onaudioprocess = event => {
      if (closed) return;
      const channel = event.inputBuffer.getChannelData(0), remaining = Math.max(0, sampleRate * VOICE_MAX_SECONDS - total);
      const chunk = channel.slice(0, remaining); chunks.push(chunk); total += chunk.length;
      onLevel(Math.min(1, Math.sqrt(chunk.reduce((sum, value) => sum + value * value, 0) / Math.max(1, chunk.length)) * 4));
      if (total >= sampleRate * VOICE_MAX_SECONDS) { cancel(); onLimit(); }
    };
    return { cancel, async stop() { cancel(); return encodeVoiceWav(chunks, sampleRate); } };
  } catch (error) { cancel(); throw error; }
};
