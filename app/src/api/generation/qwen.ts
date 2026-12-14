import type { GenerationEndpoint, GenerationRequest } from './types';

const MAX_SPEECH_CHARACTERS = 600;
const MIN_VIDEO_SECONDS = 2;
const MAX_VIDEO_SECONDS = 15;
const VIDEO_SIZES = new Set(['1280x720', '720x1280', '960x960', '1104x832', '832x1104',
  '1920x1080', '1080x1920', '1440x1440', '1648x1248', '1248x1648']);

export function validateQwenGeneration(request: GenerationRequest, endpoint: GenerationEndpoint): void {
  if (endpoint.shape === 'qwen-speech') {
    if (!/^qwen3-tts-(?:instruct-)?flash(?:-\d{4}-\d{2}-\d{2})?$/.test(request.model || '')) {
      throw new Error('百炼语音适配仅实现 Qwen3-TTS-Flash REST 系列，不冒充 CosyVoice 或音效接口');
    }
    if (!request.path.toLowerCase().endsWith('.wav')) { throw new Error('百炼语音返回 WAV，请使用.wav路径'); }
    if (Array.from(request.prompt).length > MAX_SPEECH_CHARACTERS) { throw new Error('百炼语音文本上限为600字符'); }
    if (!(request.voice || endpoint.limits?.voices?.[0])) { throw new Error('百炼语音须显式配置音色'); }
  }
  if (endpoint.shape === 'qwen-video') {
    if (request.model !== 'wan2.6-t2v') { throw new Error('当前百炼视频适配仅实现 wan2.6-t2v，不猜测其它型号协议'); }
    if (!request.path.toLowerCase().endsWith('.mp4')) { throw new Error('百炼视频返回 MP4，请使用.mp4路径'); }
    if (!Number.isInteger(request.seconds) || request.seconds! < MIN_VIDEO_SECONDS || request.seconds! > MAX_VIDEO_SECONDS) {
      throw new Error('百炼视频须明确提供2至15秒的整数时长，不采用未审批的计费默认值');
    }
    if (!request.size || !VIDEO_SIZES.has(request.size)) { throw new Error('百炼视频须明确提供受支持的720P或1080P尺寸'); }
    if (request.voice !== undefined || request.mode !== undefined) { throw new Error('百炼视频不接受语音音色或音效参数'); }
  }
}
