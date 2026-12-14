import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { ComposerSurface, ComposerEditor, ComposerToolbar, ComposerSlot } from '../components/ComposerFrame';
import { PcComposerVoiceInput } from '../components/PcComposerVoiceInput';
import { VoiceInputSettings } from '../components/VoiceInputSettings';
import { hydratePersistentKv } from '../api/persistentKv';
import { GENERATION_PRESETS, saveGenerationEndpoints } from '../api/generation/registry';
import type { InlineVoiceEvent } from '../api/systemVoiceInput';
import type { BrowserSpeechRecognizer } from '../api/browserSpeechInput';
import '../design.css';
import '../globals.css';
import '../components/interaction-polish.css';

window.__CODEGHOST_TEST__ = true;
// 原生路径测试不能意外使用Chrome实际语音服务。
Object.assign(window, { SpeechRecognition: undefined, webkitSpeechRecognition: undefined });
await hydratePersistentKv();
const fixture = { opened: 0, sent: 0, microphone: 0, requests: 0, configured: 0,
  denied: false, savesFail: false, cancelled: 0, stopped: 0, webStarted: 0, webAborted: 0,
  enableBrowser: () => {}, webText: (_text: string, _final: boolean) => {}, webError: (_error: string) => {},
  emit: (_event: InlineVoiceEvent) => {}, late: (_event: InlineVoiceEvent) => {},
  captures: [] as Array<{ start: number; end: number; focused: boolean }> };
const sessions = new Map<string, { receive(event: InlineVoiceEvent): void; resolve(): void }>();
Object.assign(window, { systemVoiceFixture: fixture });
class SyntheticSpeech implements BrowserSpeechRecognizer {
  lang = ''; continuous = false; interimResults = false;
  onstart: BrowserSpeechRecognizer['onstart'] = null; onend: BrowserSpeechRecognizer['onend'] = null;
  onerror: BrowserSpeechRecognizer['onerror'] = null; onresult: BrowserSpeechRecognizer['onresult'] = null;
  start() {
    fixture.webStarted++; this.onstart?.();
    const emit = this.onresult;
    fixture.webText = (text, isFinal) => emit?.({ resultIndex: 0, results: { length: 1, 0: { isFinal, 0: { transcript: text } } } });
    fixture.webError = error => this.onerror?.({ error });
  }
  stop() { this.onend?.(); }
  abort() { fixture.webAborted++; }
}
fixture.enableBrowser = () => Object.assign(window, { webkitSpeechRecognition: SyntheticSpeech });
const rawInvoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  if (command === 'recognize_voice_input') {
    fixture.opened++;
    const editor = document.querySelector('textarea')!;
    fixture.captures.push({ start: editor.selectionStart, end: editor.selectionEnd, focused: document.activeElement === editor });
    if (fixture.denied) throw Error('窗口已切换，请回到CodeGhost任务输入框重试');
    const id = args!.requestId as string;
    const receive = (event: InlineVoiceEvent) => (args!.onEvent as { onmessage(event: InlineVoiceEvent): void }).onmessage(event);
    fixture.emit = receive;
    return new Promise(resolve => {
      sessions.set(id, { receive, resolve: () => resolve(undefined as never) });
      receive({ kind: 'listening' });
    });
  }
  if (command === 'finish_voice_input') {
    const id = args!.requestId as string, session = sessions.get(id);
    if (args!.cancel) fixture.cancelled++; else fixture.stopped++;
    if (session) { fixture.late = session.receive; sessions.delete(id); session.resolve(); }
    return undefined as never;
  }
  if (fixture.savesFail && command === 'persistent_kv_compare_exchange') throw Error('合成磁盘拒绝');
  if (command === 'get_api_key') return 'fixture-only-key' as never;
  return rawInvoke(command, args);
};
window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => {
  fixture.microphone++; return { getTracks: () => [{ stop() {} }] };
} } });
class SyntheticAudioContext {
  sampleRate = 16000; destination = {}; timer?: ReturnType<typeof setInterval>;
  async resume() {} async close() { clearInterval(this.timer); }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createGain() { return { gain: { value: 0 }, connect() {} }; }
  createScriptProcessor() {
    const processor = { onaudioprocess: undefined as ((event: unknown) => void) | undefined, connect() {}, disconnect() {} };
    this.timer = setInterval(() => processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(.2) } }), 20);
    return processor;
  }
}
Object.assign(window, { AudioContext: SyntheticAudioContext });
const rawFetch = window.fetch;
window.fetch = async (url, init) => {
  if (!String(url).startsWith('http://127.0.0.1:19999/')) return rawFetch(url, init);
  fixture.requests++; return Response.json({ text: '自定义服务合成文字' });
};
function App() {
  const editor = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(''), [identity, setIdentity] = useState(0);
  const [disabled, setDisabled] = useState(false), [theme, setTheme] = useState('dark');
  return <div id="app" data-theme={theme} style={{ padding: 24, minHeight: '100vh' }}>
    <div style={{ maxWidth: 800, margin: '110px auto 0' }}>
      <ComposerSurface><ComposerEditor ref={editor} aria-label="任务草稿" value={draft} onChange={event => setDraft(event.target.value)} />
        <ComposerToolbar><ComposerSlot name="voice"><PcComposerVoiceInput identity={String(identity)} draft={draft} onDraft={setDraft}
          editorRef={editor} disabled={disabled} interrupted={disabled} onConfigure={() => fixture.configured++} /></ComposerSlot>
          <ComposerSlot name="submit"><button type="button" aria-label="发送任务" onClick={() => fixture.sent++}>发送</button></ComposerSlot>
        </ComposerToolbar></ComposerSurface>
      <VoiceInputSettings onConfigure={() => fixture.configured++} />
      <button onClick={() => setIdentity(value => value + 1)}>切换会话</button>
      <button onClick={() => setDisabled(value => !value)}>切换禁用</button>
      <button onClick={() => setTheme(value => value === 'dark' ? 'light' : 'dark')}>切换主题</button>
      <button onClick={() => saveGenerationEndpoints([{ ...GENERATION_PRESETS.find(item => item.id === 'openai-transcription')!,
        id: 'system-voice-asr-fixture', baseUrl: 'http://127.0.0.1:19999/v1', models: ['fixture-asr'], enabled: true }])}>准备自定义测试端点</button>
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
