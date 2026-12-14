import type { AttachmentData } from './attachments';

export type AudioFormat = 'mp3' | 'wav' | 'm4a' | 'ogg';
export const MAX_AUDIO_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const AUDIO_FORMATS: AudioFormat[] = ['mp3', 'wav', 'm4a', 'ogg'];
export const AUDIO_MIME: Record<AudioFormat, string> = {
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg',
};
export const AUDIO_INPUT_NOTICE = '音频只发送给已明确声明音频输入能力的模型；否则须逐次批准独立 ASR 转写。转写不等于理解音色、音乐或环境声，未配置时停止，不静默丢弃。';

export function audioBlobFormat(mime: string, extension: string): AudioFormat | undefined {
  const aliases: Record<string, AudioFormat> = {
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
    'audio/wave': 'wav', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg',
  };
  const byMime = Object.hasOwn(aliases, mime) ? aliases[mime] : undefined;
  const byExtension = AUDIO_FORMATS.find(format => format === extension);
  if (byMime && byExtension && byMime !== byExtension) {
    throw new Error('音频类型与扩展名不一致');
  }
  return byExtension || byMime;
}

export function validateAudioAttachment(attachment: Pick<AttachmentData, 'kind' | 'mime' | 'size' | 'content'>): AudioFormat {
  const format = AUDIO_FORMATS.find(value => AUDIO_MIME[value] === attachment.mime);
  if (attachment.kind !== 'audio' || !format) { throw new Error('音频必须为 mp3/wav/m4a/ogg'); }
  if (!Number.isSafeInteger(attachment.size) || attachment.size <= 0 || attachment.size > MAX_AUDIO_ATTACHMENT_BYTES) {
    throw new Error('音频必须非空且不超过25 MiB');
  }
  const encoded = attachment.content;
  if (typeof encoded !== 'string' || !encoded || encoded.length > Math.ceil(MAX_AUDIO_ATTACHMENT_BYTES / 3) * 4
    || encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new Error('音频 base64 无效或超限');
  }
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  if (encoded.length / 4 * 3 - padding !== attachment.size || btoa(atob(encoded.slice(-4))) !== encoded.slice(-4)) {
    throw new Error('音频 base64 不是规范编码或与字节数不符');
  }
  const header = atob(encoded.slice(0, 64));
  const valid = format === 'wav' ? attachment.size >= 44 && header.startsWith('RIFF') && header.slice(8, 12) === 'WAVE'
    : format === 'mp3' ? attachment.size > 10 && (header.startsWith('ID3')
      || (header.charCodeAt(0) === 255 && (header.charCodeAt(1) & 0xe0) === 0xe0))
      : format === 'ogg' ? header.startsWith('OggS') : attachment.size > 16 && header.slice(4, 8) === 'ftyp';
  if (!valid) { throw new Error('音频文件头与声明格式不符；未发送'); }
  return format;
}

export function audioAttachmentBytes(attachment: AttachmentData): Uint8Array<ArrayBuffer> {
  validateAudioAttachment(attachment);
  return Uint8Array.from(atob(attachment.content), character => character.charCodeAt(0));
}
