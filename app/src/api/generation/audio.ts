import { generationRequest, mappedOutput } from './transport';
import { customGeneration } from './custom';
import { validateQwenGeneration } from './qwen';
import type { PreparedGenerationItem } from './types';
import { generateNativeAudio } from './nativeGeneration';

export async function generateAudioBytes(item: PreparedGenerationItem, key: string, signal: AbortSignal): Promise<Uint8Array> {
  if (item.endpoint.shape === 'custom') return customGeneration(item, key, signal);
  if (item.endpoint.shape === 'openai-chat-audio' && item.kind === 'audio-speech') return generateNativeAudio(item, key, signal);
  if (item.endpoint.shape === 'qwen-speech' && item.kind === 'audio-speech') {
    validateQwenGeneration(item.request, item.endpoint);
    return mappedOutput(await generationRequest(item.endpoint, '/api/v1/services/aigc/multimodal-generation/generation', {
      model: item.request.model, input: { text: item.request.prompt,
        voice: item.request.voice || item.endpoint.limits?.voices?.[0], language_type: 'Auto' },
    }, key, signal), { encoding: 'url', field: 'output.audio.url' }, signal, item.endpoint);
  }
  if (item.endpoint.shape !== 'openai-speech' || item.kind !== 'audio-speech') throw new Error('该端点不支持请求的音频模式；语音不能代替音效');
  return mappedOutput(await generationRequest(item.endpoint, '/audio/speech', {
    model: item.request.model, input: item.request.prompt, voice: item.request.voice || item.endpoint.limits?.voices?.[0] || 'alloy',
    response_format: item.request.path.toLowerCase().endsWith('.wav') ? 'wav' : 'mp3',
  }, key, signal), { encoding: 'binary' }, signal);
}
