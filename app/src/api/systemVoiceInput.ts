import { Channel, invoke } from '@tauri-apps/api/core';
import { compareExchangePersistentItem, persistentStorage, readPersistentItem, subscribePersistence } from './persistentKv';
import { abortable } from './requestDeadline';
import { browserSpeechConstructor, finishBrowserSpeech, recognizeBrowserSpeech } from './browserSpeechInput';

const VOICE_INPUT_MODE_KEY = 'codeghost.voice-input-mode.v1';
export type VoiceInputMode = 'system' | 'custom-asr';
export interface VoiceInputPreference { mode: VoiceInputMode; raw: string | null }
const modeFromRaw = (raw: string | null): VoiceInputMode => raw === 'custom-asr' ? 'custom-asr' : 'system';
const modeListeners = new Set<() => void>();
const notifyMode = () => { for (const listener of modeListeners) {
  try { listener(); } catch { modeListeners.delete(listener); }
} };
export function subscribeVoiceInputMode(listener: () => void): () => void {
  modeListeners.add(listener);
  const unsubscribe = subscribePersistence(listener);
  return () => { modeListeners.delete(listener); unsubscribe(); };
}

/** 默认使用无界面系统听写，不根据已有模型配置自动发送音频。 */
export function getVoiceInputMode(): VoiceInputMode {
  return modeFromRaw(persistentStorage.getItem(VOICE_INPUT_MODE_KEY));
}
export async function loadVoiceInputPreference(): Promise<VoiceInputPreference> {
  const raw = await readPersistentItem(VOICE_INPUT_MODE_KEY);
  notifyMode();
  return { mode: modeFromRaw(raw), raw };
}
export async function saveVoiceInputPreference(mode: VoiceInputMode, expected: VoiceInputPreference): Promise<VoiceInputPreference> {
  if (mode !== 'system' && mode !== 'custom-asr') throw new Error('语音输入方式无效');
  const saved = await compareExchangePersistentItem(VOICE_INPUT_MODE_KEY, expected.raw, mode);
  notifyMode();
  if (!saved.swapped) throw new Error('语音设置已在另一窗口修改，请重新读取');
  return { mode, raw: mode };
}

export type InlineVoiceEvent = { kind: 'listening' } | { kind: 'partial' | 'final'; text: string };
interface InlineVoiceOptions {
  editor: HTMLTextAreaElement | null; requestId: string; signal: AbortSignal;
  onEvent(event: InlineVoiceEvent): void;
}
interface SystemVoiceDependencies {
  nextFrame(): Promise<void>;
  recognize(id: string, receive: (event: InlineVoiceEvent) => void): Promise<void>;
  finish(id: string, cancel: boolean): Promise<void>;
}
const nativeSystemVoice: SystemVoiceDependencies = {
  nextFrame: () => new Promise(resolve => requestAnimationFrame(() => resolve())),
  recognize: (requestId, receive) => {
    const create = browserSpeechConstructor();
    return create ? recognizeBrowserSpeech(requestId, receive, create)
      : invoke('recognize_voice_input', { requestId, onEvent: new Channel(receive) });
  },
  finish: (requestId, cancel) => finishBrowserSpeech(requestId, cancel) ? Promise.resolve()
    : invoke('finish_voice_input', { requestId, cancel }),
};

/** 识别会话有界运行；取消后拒绝迟到文字，不唤起Win+H或自动发送任务。 */
export async function recognizeInlineVoice(options: InlineVoiceOptions,
  dependencies: SystemVoiceDependencies = nativeSystemVoice): Promise<void> {
  const { editor, signal, requestId, onEvent } = options;
  signal.throwIfAborted();
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requestId)) throw new Error('语音会话标识无效');
  if (!editor || !editor.isConnected || editor.disabled || editor.readOnly) throw new Error('请先打开可编辑的任务输入框');
  const start = editor.selectionStart, end = editor.selectionEnd, direction = editor.selectionDirection;
  editor.focus({ preventScroll: true });
  editor.setSelectionRange(start, end, direction);
  await dependencies.nextFrame();
  signal.throwIfAborted();
  if (!editor.isConnected || editor.disabled || editor.readOnly || editor.ownerDocument.activeElement !== editor) {
    throw new Error('输入焦点已变化，请回到任务输入框重试');
  }
  const controller = new AbortController(); let failure: unknown;
  const abort = () => { controller.abort(); void dependencies.finish(requestId, true).catch(() => undefined); };
  const timer = setTimeout(() => { failure = new Error('语音输入等待超时，请重试'); abort(); }, 110_000);
  signal.addEventListener('abort', abort, { once: true });
  try {
    await abortable(dependencies.recognize(requestId, event => {
      if (controller.signal.aborted || signal.aborted) return;
      try {
        if (!event || !['listening', 'partial', 'final'].includes(event.kind)
          || (event.kind !== 'listening' && (typeof event.text !== 'string' || event.text.length > 16000))) {
          throw new Error('语音识别回执无效');
        }
        onEvent(event);
      } catch (cause) { failure = cause; abort(); }
    }), controller.signal);
  } catch (cause) { throw failure ?? cause; }
  finally {
    controller.abort(); clearTimeout(timer); signal.removeEventListener('abort', abort);
  }
}

export const finishInlineVoice = (requestId: string): Promise<void> => nativeSystemVoice.finish(requestId, false);
