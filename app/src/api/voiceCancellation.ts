import { readPersistentItem, updatePersistentItem } from './persistentKv';

const KEY = 'codeghost.voice-cancel.v1';
const validToken = (token: string) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token);
function tokens(raw: string | null): string[] {
  const value: unknown = JSON.parse(raw ?? '[]');
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !validToken(item))) throw new Error('语音取消记录无效');
  return value.slice(-64);
}
export function cancelVoiceTranscription(token: string) {
  if (!validToken(token)) throw new Error('语音操作身份无效');
  updatePersistentItem(KEY, raw => JSON.stringify([...tokens(raw).filter(item => item !== token), token].slice(-64)));
}
/** 仅检查自己的取消标识。独立CLI写入后协作中止，使ASR finally仍能落盘用量。 */
export async function watchVoiceCancellation(token: string): Promise<{ signal: AbortSignal; close(): void }> {
  if (!validToken(token)) throw new Error('语音操作身份无效');
  const controller = new AbortController(); let reading = false, closed = false;
  const check = async () => {
    if (closed || reading) return; reading = true;
    try { if (tokens(await readPersistentItem(KEY)).includes(token)) controller.abort(); }
    catch { controller.abort(new Error('语音取消状态无法读取，已停止转写')); }
    finally { reading = false; }
  };
  await check();
  const timer = setInterval(() => { void check(); }, 250);
  return { signal: controller.signal, close() {
    closed = true; clearInterval(timer);
    updatePersistentItem(KEY, raw => JSON.stringify(tokens(raw).filter(item => item !== token)));
  } };
}
