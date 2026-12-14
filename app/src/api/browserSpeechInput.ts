import type { InlineVoiceEvent } from './systemVoiceInput';

interface SpeechResult { isFinal: boolean; 0: { transcript: string } }
interface SpeechResults { resultIndex: number; results: { length: number; [index: number]: SpeechResult } }
export interface BrowserSpeechRecognizer {
  lang: string; continuous: boolean; interimResults: boolean;
  onstart: (() => void) | null; onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: SpeechResults) => void) | null;
  start(): void; stop(): void; abort(): void;
}
export interface BrowserSpeechScope {
  SpeechRecognition?: new () => BrowserSpeechRecognizer;
  webkitSpeechRecognition?: new () => BrowserSpeechRecognizer;
}
interface SpeechSession { finish(cancel: boolean): void }
const sessions = new Map<string, SpeechSession>();
const LISTEN_LIMIT_MS = 60_000;
const STOP_LIMIT_MS = 5_000;

/** 只检测当前宿主真实暴露的API，不将浏览器版本或麦克风授权当作支持证据。 */
export function browserSpeechConstructor(scope: BrowserSpeechScope = window as BrowserSpeechScope) {
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/** 把浏览器及Windows服务错误收敛为可操作的简短说明，不展示堆栈或原始长回执。 */
export function voiceInputErrorMessage(cause: unknown): string {
  const error = cause instanceof Error ? cause.message : String(cause);
  if (/not-allowed|service-not-allowed|未获授权|权限|permission|denied/i.test(error)) return '麦克风不可用，请检查系统权限';
  if (/80045509|在线语音|online.*speech/i.test(error)) return '系统语音服务未开启，请检查语音设置';
  if (/language-not-supported|语音语言|语言包/.test(error)) return '当前语音语言不可用，请检查语言设置';
  if (/audio-capture|麦克风/.test(error)) return '未检测到可用麦克风';
  if (/no-speech/.test(error)) return '未听清，请再说一次';
  if (/network|网络/i.test(error)) return '语音服务连接失败，请检查网络';
  if (/超时|timeout/i.test(error)) return '语音识别超时，请重试';
  if (/焦点|窗口|输入框|focus/.test(error)) return '输入位置已变化，请回到输入框重试';
  if (/不支持|尚未支持|not.supported/i.test(error)) return '当前环境不支持语音识别';
  return '语音暂不可用，请重试';
}

/** 用户点击后才启动浏览器听写；失败不自动切换服务，结束只回填草稿。 */
export function recognizeBrowserSpeech(requestId: string, receive: (event: InlineVoiceEvent) => void,
  create: new () => BrowserSpeechRecognizer): Promise<void> {
  if (sessions.size) return Promise.reject(new Error('已有语音输入正在进行'));
  return new Promise((resolve, reject) => {
    const engine = new create(), confirmed = new Set<number>();
    let closed = false, stopping = false, heard = false;
    let timer: ReturnType<typeof setTimeout>;
    const complete = (error?: unknown) => {
      if (closed) return;
      closed = true; clearTimeout(timer); sessions.delete(requestId);
      engine.onstart = null; engine.onend = null; engine.onerror = null; engine.onresult = null;
      try { engine.abort(); } catch { /* 已结束的浏览器实现可能拒绝重复取消，不影响结果。 */ }
      if (error) reject(error); else resolve();
    };
    const finish = (cancel: boolean) => {
      if (closed) return;
      if (cancel) { complete(); return; }
      if (stopping) return;
      stopping = true; clearTimeout(timer);
      timer = setTimeout(() => complete(new Error('语音识别超时')), STOP_LIMIT_MS);
      try { engine.stop(); } catch (error) { complete(error); }
    };
    sessions.set(requestId, { finish });
    engine.lang = 'zh-CN'; engine.continuous = true; engine.interimResults = true;
    engine.onstart = () => {
      if (closed || stopping) return;
      try { receive({ kind: 'listening' }); } catch (error) { complete(error); }
    };
    engine.onend = () => complete(!heard && !stopping ? new Error('no-speech') : undefined);
    engine.onerror = event => complete(new Error(event.error));
    engine.onresult = event => {
      if (closed) return;
      try {
        for (let index = event.resultIndex; index < event.results.length; index++) {
          const result = event.results[index];
          if (confirmed.has(index)) continue;
          const text = result[0].transcript;
          if (result.isFinal) { confirmed.add(index); heard ||= !!text.trim(); }
          receive({ kind: result.isFinal ? 'final' : 'partial', text });
        }
      } catch (error) { complete(error); }
    };
    timer = setTimeout(() => finish(false), LISTEN_LIMIT_MS);
    try { engine.start(); } catch (error) { complete(error); }
  });
}

/** 返回是否属于浏览器会话，避免同一请求同时停止两套引擎。 */
export function finishBrowserSpeech(requestId: string, cancel: boolean): boolean {
  const session = sessions.get(requestId);
  if (!session) return false;
  session.finish(cancel); return true;
}
