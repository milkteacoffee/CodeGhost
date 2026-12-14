// Rust fallback sends exactly one UTF-8 JSON request over stdin; direct --request remains supported.
export const MAX_HEADLESS_REQUEST_BYTES = 1024 * 1024;

function checkedText(text) {
  if (Buffer.byteLength(text, 'utf8') > MAX_HEADLESS_REQUEST_BYTES) throw new Error('headless 请求超过 1 MiB 传输上限');
  return text.trim() || null;
}

export async function readHeadlessRequest({ args = process.argv.slice(2), input = process.stdin } = {}) {
  const flags = args.flatMap((value, index) => value === '--request' ? [index] : []);
  if (flags.length > 1) throw new Error('headless 只接受一份 --request 请求');
  if (flags.length === 1) {
    const value = args[flags[0] + 1];
    if (!value || value.startsWith('--')) throw new Error('--request 需要非空 JSON 参数');
    const text = checkedText(value);
    if (!text) throw new Error('--request 需要非空 JSON 参数');
    return text;
  }
  if (input.isTTY) return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of input) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_HEADLESS_REQUEST_BYTES) throw new Error('headless 请求超过 1 MiB 传输上限');
    chunks.push(buffer);
  }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)); }
  catch { throw new Error('headless 请求必须是有效 UTF-8'); }
  return text.trim() || null;
}
