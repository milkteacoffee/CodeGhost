/** 与原生无损文件合同相同的有界编码白名单；auto不构成旧编码写入确认。 */
export const FILE_ENCODINGS = ['UTF-8','UTF-16LE','UTF-16BE','GBK','gb18030','Big5','Shift_JIS','windows-1252'] as const;
export function fileEncoding(value: unknown): string | undefined {
  if (value===undefined) return;
  if (typeof value!=='string' || value.length>40) throw new Error('encoding必须是受支持的文本编码');
  const label=value.trim().toLowerCase();
  if (label==='auto') return 'auto';
  const selected=FILE_ENCODINGS.find(item=>item.toLowerCase()===label);
  if (!selected) throw new Error('不支持此encoding，请选择UTF-8、UTF-16LE/BE、gb18030、GBK、Big5、Shift_JIS或windows-1252');
  return selected;
}
