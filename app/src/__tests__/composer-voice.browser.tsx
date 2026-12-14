import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { ComposerSurface, ComposerEditor, ComposerToolbar, ComposerSlot } from '../components/ComposerFrame';
import { ComposerVoiceInput } from '../components/ComposerVoiceInput';
import { ComposerModelButton, ComposerSendButton } from '../components/ComposerButtons';
import { ExecutionModeMenu } from '../components/ExecutionModeMenu';
import { ModelEgressSettings } from '../components/ModelEgressSettings';
import { modelEgressTransport } from '../api/dataFlow';
import { prepareVoiceTranscription, transcribeVoice } from '../api/voiceTranscription';
import { encodeVoiceWav } from '../api/voiceRecording';
import { GENERATION_PRESETS, saveGenerationEndpoints } from '../api/generation/registry';
import { hydratePersistentKv } from '../api/persistentKv';
import { ideVoiceInput } from '../ideWorkbench/voiceInput';
import { receiveReply, request } from '../ideWorkbench/protocol';
import { FolderOpen, Plus } from 'lucide-react';
import '../design.css';
import '../globals.css';
import '../ideWorkbench/workbench.css';

window.__CODEGHOST_TEST__ = true;
await hydratePersistentKv();
const fixture = { slow: false, denied: false, failure: false, prepareFailure: false, savesFail: false, starts: 0, stopped: 0, cancelled: 0, requests: 0, sent: 0, configured: 0,
  release: undefined as (() => void) | undefined, messages: [] as Record<string, unknown>[] };
Object.assign(window, { voiceFixture: fixture });
const rawInvoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  if (command === 'get_api_key') return 'synthetic-voice-key' as never;
  if (fixture.savesFail && command === 'persistent_kv_compare_exchange') throw Error('合成磁盘拒绝');
  return rawInvoke(command, args);
};
window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
const endpoint = { ...GENERATION_PRESETS.find(item => item.id === 'openai-transcription')!, id: 'voice-browser',
  baseUrl: 'http://127.0.0.1:19999/v1', models: ['synthetic-asr'], enabled: true };
saveGenerationEndpoints([endpoint]);
const rawFetch = window.fetch;
window.fetch = async (url, init) => {
  if (!String(url).startsWith(endpoint.baseUrl)) return rawFetch(url, init);
  fixture.requests++;
  if (fixture.slow) await new Promise<void>((resolve, reject) => {
    fixture.release = resolve;
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
  });
  if (fixture.failure) return Response.json({ error: 'synthetic ASR failure' }, { status: 400 });
  return Response.json({ text: '合成识别文本' });
};
Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => {
  fixture.starts++; if (fixture.denied) throw Error('麦克风权限被拒绝');
  return { getTracks: () => [{ stop: () => fixture.stopped++ }] };
} } });
class SyntheticAudioContext {
  sampleRate = 48000; destination = {}; timer?: ReturnType<typeof setInterval>;
  async resume() {} async close() { clearInterval(this.timer); }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createGain() { return { gain: { value: 0 }, connect() {} }; }
  createScriptProcessor() {
    const processor = { onaudioprocess: undefined as ((event: unknown) => void) | undefined, connect() {}, disconnect() {} };
    this.timer = setInterval(() => processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(.12) } }), 20);
    return processor;
  }
}
Object.assign(window, { AudioContext: SyntheticAudioContext });
const pending = new Map<string, AbortController>();
const ideEgress: import('../api/dataFlow').ModelEgressTransport = {
  load: () => request('inspect', { operation: 'workspace', payload: { action: 'modelEgress', command: 'read' } }),
  save: (enabled, expected) => request('inspect', { operation: 'workspace', payload: { action: 'modelEgress', command: 'save', enabled, expected } }),
};
window.codeghostPost = message => {
  fixture.messages.push(message);
  const id = String(message.id), payload = message.payload as Record<string, unknown>;
  if (message.type === 'cancelVoiceQuery') { fixture.cancelled++; pending.get(String(message.requestId))?.abort(); return; }
  if (message.type === 'voiceCancel') { fixture.stopped++; return; }
  let task: Promise<unknown>;
  if (message.type === 'voiceStart') { fixture.starts++; task = fixture.denied ? Promise.reject(Error('麦克风权限被拒绝')) : Promise.resolve({}); }
  else if (message.type === 'voiceLevel') task = Promise.resolve({ level: .5 });
  else if (message.type === 'voiceStop') { fixture.stopped++; task = Promise.resolve(encodeVoiceWav([new Float32Array(4800).fill(.12)], 48000)); }
  else if (message.type === 'inspect' && payload?.action === 'modelEgress') task = payload.command === 'read' ? modelEgressTransport.load()
    : modelEgressTransport.save(payload.enabled as boolean, payload.expected as never);
  else if (message.type === 'inspect' && payload?.action === 'voiceInput') {
    window.dispatchEvent(new CustomEvent('fixture-query', { detail: true }));
    const controller = new AbortController(); pending.set(id, controller);
    task = payload.command === 'prepare' ? prepareVoiceTranscription(payload.audio as never)
      : transcribeVoice(payload.audio as never, String(payload.expected), controller.signal).then(text => ({ text }));
  } else task = Promise.resolve({});
  void task.then(data => receiveReply({ id, data }), error => receiveReply({ id, error: error.message })).finally(() => {
    pending.delete(id); window.dispatchEvent(new CustomEvent('fixture-query', { detail: false }));
  });
};
function App() {
  const [draft, setDraft] = useState(''), [identity, setIdentity] = useState(1), [theme, setTheme] = useState('dark');
  const [mode, setMode] = useState('confirm-changes');
  const [querying, setQuerying] = useState(false);
  useEffect(() => { const listener = (event: Event) => setQuerying((event as CustomEvent<boolean>).detail);
    window.addEventListener('fixture-query', listener); return () => window.removeEventListener('fixture-query', listener); }, []);
  const ide = location.search.includes('ide');
  return <div id="app" data-theme={theme} className={ide ? 'ide-workbench' : ''} style={{ padding: 20 }}>
    <div style={{ width: '100%', maxWidth: 790, margin: '160px auto 0' }}>
      <ComposerSurface><ComposerEditor aria-label="任务草稿" value={draft} onChange={e => setDraft(e.target.value)} />
        <ComposerToolbar aria-label="任务输入工具栏">
          <ComposerSlot name="shortcuts"><button className="cg-composer-add-trigger" aria-label="附件"><Plus size={16} /></button><button className="composer-shortcut" aria-label="命令">/</button><button className="composer-shortcut" aria-label="引用">@</button></ComposerSlot>
          <ComposerSlot name="project"><button className="ide-project-chip" aria-label="项目上下文"><FolderOpen size={16} /><span>synthetic-project</span></button></ComposerSlot>
          <span className="cg-composer-divider" />
          <ComposerSlot name="execution"><ExecutionModeMenu value={ide ? mode : mode === 'confirm-changes' ? 'autoedit' : mode} ide={ide} onChange={setMode} /></ComposerSlot>
          <ComposerSlot name="context"><button className="context-meter" aria-label="上下文用量">20</button></ComposerSlot>
          <ComposerSlot name="voice"><ComposerVoiceInput identity={String(identity)} draft={draft} onDraft={setDraft} disabled={querying} transport={ide ? ideVoiceInput : undefined} onConfigure={() => fixture.configured++} /></ComposerSlot>
          <ComposerSlot name="models"><ComposerModelButton model="synthetic-model" label="synthetic-long-model-for-layout" /></ComposerSlot>
          <ComposerSlot name="submit"><ComposerSendButton aria-label="发送任务" onClick={() => fixture.sent++} /></ComposerSlot>
        </ComposerToolbar>
      </ComposerSurface>
      <button onClick={() => setIdentity(value => value + 1)}>切换身份</button><button onClick={() => setTheme(value => value === 'dark' ? 'light' : 'dark')}>切换主题</button>
      <ModelEgressSettings transport={ide ? ideEgress : undefined} />
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
