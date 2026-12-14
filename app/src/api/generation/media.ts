export const MAX_GENERATED_BYTES = 32 * 1024 * 1024;
export function decodeGeneratedBase64(encoded: unknown): Uint8Array {
  if (typeof encoded !== 'string' || !encoded || encoded.length > Math.ceil(MAX_GENERATED_BYTES / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new Error('生成端点返回无效或超限的base64');
  const binary = atob(encoded);
  if (binary.length > MAX_GENERATED_BYTES || btoa(binary) !== encoded) throw new Error('生成内容过大或base64不是规范编码');
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
export function encodeGeneratedBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(binary);
}
export function inspectGeneratedMedia(bytes: Uint8Array, path: string): { mime: string; dimensions?: { width: number; height: number }; durationMs?: number } {
  if (!bytes.length || bytes.length > MAX_GENERATED_BYTES) throw new Error('生成产物为空或超过32MiB');
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const extension = path.split('.').at(-1)?.toLowerCase();
  let mime = '';
  let dimensions: { width: number; height: number } | undefined;
  if (extension === 'png' && bytes.length >= 33 && ascii(1, 3) === 'PNG' && bytes[0] === 137 && ascii(12, 4) === 'IHDR') {
    mime = 'image/png'; dimensions = { width: view.getUint32(16), height: view.getUint32(20) };
  } else if (['jpg', 'jpeg'].includes(extension || '') && bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217) {
    mime = 'image/jpeg';
    for (let offset = 2; offset + 8 < bytes.length;) {
      if (bytes[offset] !== 255) break;
      const marker = bytes[offset + 1];
      if ([0xc0, 0xc1, 0xc2].includes(marker)) { dimensions = { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) }; break; }
      const length = view.getUint16(offset + 2);
      if (length < 2) break;
      offset += length + 2;
    }
  } else if (extension === 'webp' && bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    mime = 'image/webp';
    if (ascii(12, 4) === 'VP8X') dimensions = { width: 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16), height: 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16) };
  } else if (extension === 'wav' && bytes.length >= 44 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE') {
    mime = 'audio/wav';
  } else if (extension === 'mp3' && bytes.length > 10 && (ascii(0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0))) {
    mime = 'audio/mpeg';
  } else if (extension === 'ogg' && ascii(0, 4) === 'OggS') mime = 'audio/ogg';
  else if (['m4a', 'mp4'].includes(extension || '') && bytes.length > 16 && ascii(4, 4) === 'ftyp') mime = extension === 'm4a' ? 'audio/mp4' : 'video/mp4';
  else if (extension === 'webm' && bytes.length > 8 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) mime = 'video/webm';
  if (!mime || (dimensions && (!dimensions.width || !dimensions.height || dimensions.width > 32768 || dimensions.height > 32768))) throw new Error('生成字节与文件类型不匹配或尺寸无效；未落盘');
  return { mime, dimensions };
}
