import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { WorkbenchPages } from '../components/WorkbenchPages';
import { ModalModels } from '../components/ModalModels';
import { ModelPanel } from '../components/ModelPanel';
import { AppProvider, useAppDispatch, useAppState } from '../store/store';
import { GenerationCredentialPicker } from '../components/GenerationCredentialPicker';
import { ComposerAddMenu } from '../components/ComposerAddMenu';
import { IconSprite } from '../components/Icons';
import { hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import { getGenerationEndpoints, saveGenerationEndpoints } from '../api/generation/registry';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfigStore';
import { clearEndpointHealth } from '../api/providerHealth';
import type { GenerationEndpoint } from '../api/generation/types';
import type { Message } from '../data/types';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import '../design.css';

const sample = document.createElement('canvas'); sample.width = 640; sample.height = 360;
const drawing = sample.getContext('2d')!;
const gradient = drawing.createLinearGradient(0, 0, 640, 360);
gradient.addColorStop(0, '#253f76'); gradient.addColorStop(1, '#62bcac');
drawing.fillStyle = gradient; drawing.fillRect(0, 0, 640, 360);
drawing.fillStyle = '#e9f4ed'; drawing.beginPath(); drawing.arc(490, 100, 38, 0, Math.PI * 2); drawing.fill();
drawing.fillStyle = '#193c55'; drawing.beginPath(); drawing.moveTo(0, 300); drawing.lineTo(220, 130);
drawing.lineTo(420, 360); drawing.lineTo(0, 360); drawing.fill();
drawing.fillStyle = '#ffffff'; drawing.font = '22px sans-serif'; drawing.fillText('LOCAL PREVIEW / SYNTHETIC FIXTURE', 36, 325);
const png = sample.toDataURL('image/png').split(',')[1];
const image: GenerationEndpoint = { id: 'fixture-image', label: '图片离线夹具', kind: 'image', shape: 'gemini-content-image',
  baseUrl: 'https://generation.example.test/v1beta', models: ['fixture-image-model', 'fixture-image-alt'], enabled: true, verified: false };
const speech: GenerationEndpoint = { ...image, id: 'fixture-speech', label: '语音离线夹具', kind: 'audio-speech', shape: 'openai-speech', models: ['fixture-speech-model'], limits: { voices: ['alloy', 'nova'] } };
const video: GenerationEndpoint = { ...image, id: 'fixture-video', label: '视频离线夹具', kind: 'video', shape: 'qwen-video', models: ['wan2.6-t2v'], limits: { sizes: ['1280x720', '720x1280'], maxSeconds: 15 } };
const fixture = { requests: [] as Array<{ url: string; body: unknown }>, messages: [] as Message[], mode: 'success',
  aborts: 0, finish: () => {},
  credentialReads: [] as string[], endpoints: getGenerationEndpoints, provider: getProviderOverride,
  selectedDirectory: 'D:/synthetic' as string | null, failPick: false, failAuthorize: false, credential: 'synthetic-key',
  files: new Map<string, Uint8Array>(), calls: [] as string[], change: (_mode: string, _workspace?: string) => {},
  reset: () => { fixture.requests.length = 0; fixture.messages.length = 0; fixture.files.clear(); fixture.credential = 'synthetic-key';
    fixture.mode = 'success'; fixture.failPick = false; fixture.failAuthorize = false; fixture.aborts = 0;
    fixture.selectedDirectory = 'D:/synthetic'; clearEndpointHealth('gen::fixture-image'); },
};
const disk = new Map<string, string>();
const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  fixture.calls.push(command);
  if (command === 'persistent_kv_migrate_secrets') return null;
  if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
  if (command === 'persistent_kv_get') return disk.get(String(args.key)) ?? null;
  if (command === 'persistent_kv_set') { disk.set(String(args.key), String(args.value)); return null; }
  if (command === 'persistent_kv_remove') { disk.delete(String(args.key)); return null; }
  if (command === 'get_api_key') { fixture.credentialReads.push(String(args.providerId)); return fixture.credential; }
  if (command === 'list_configured_providers') {
    return (args.providerIds as string[]).map(id => ({ id, has_key: ['oneapi', 'oneapi-picture'].includes(id) }));
  }
  if (command === 'plugin:dialog|open') { if (fixture.failPick) throw new Error('fixture pick'); return fixture.selectedDirectory; }
  if (command === 'authorize_workspace') { if (fixture.failAuthorize) throw new Error('fixture authorize'); return { path: args.path }; }
  if (command === 'path_exists') return { success: true, data: fixture.files.has(String(args.path)) };
  if (command === 'read_workspace_attachment') return { kind: 'image', path: args.path, name: 'ref.png', content: png,
    size: atob(png).length, mime: 'image/png' };
  if (command === 'write_binary_file') {
    const bytes = Uint8Array.from(atob(String(args.contentBase64)), character => character.charCodeAt(0));
    if (fixture.files.has(String(args.path))) throw new Error('fixture refuses overwrite'); fixture.files.set(String(args.path), bytes);
    const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return { success: true, data: { path: args.path, bytes: bytes.length, sha256 } };
  }
  throw new Error(`Unexpected synthetic IPC: ${command}`);
};
Object.assign(window, { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(invoke, disk) }, __generationFixture: fixture });
const originalFetch = window.fetch.bind(window);
window.fetch = async (input, options) => {
  const url = String(input);
  if (!url.startsWith('https://generation.example.test/') && !url.startsWith('https://relay.example.test/')) {
    return originalFetch(input, options);
  }
  fixture.requests.push({ url, body: options?.body ? JSON.parse(String(options.body)) : null });
  if (fixture.mode === 'hold') return new Promise((resolve, reject) => {
    fixture.finish = () => resolve(Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }] }));
    options?.signal?.addEventListener('abort', () => { fixture.aborts++; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
  if (fixture.mode === 'network-failure') throw new Error('fixture network failure');
  if (fixture.mode === 'unauthorized') return new Response('fixture credential', { status: 401 });
  if (fixture.mode === 'text-only') return Response.json({ candidates: [{ content: { parts: [{ text: 'no image' }] } }] });
  if (url.endsWith('/images/generations')) { return Response.json({ data: [{ b64_json: png }] }); }
  return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }] });
};
await hydratePersistentKv();
saveProviderOverride('oneapi', { baseUrl: 'https://relay.example.test/v1', displayName: '演示中转', protocol: 'responses',
  models: ['fixture-chat-model'], flagshipModel: 'fixture-chat-model' });
saveProviderOverride('oneapi-picture', { parentProviderId: 'oneapi', groupName: '图片密钥',
  models: ['gpt-image-1'], flagshipModel: 'gpt-image-1' });
saveProviderOverride('oneapi-invalid', { baseUrl: 'https://127.0.0.1/v1', displayName: '不可用地址夹具' });
export function Fixture() {
  const [view, setView] = useState({ mode: 'empty', workspace: '', revision: 0 });
  const [picked, setPicked] = useState('');
  useEffect(() => {
    fixture.change = (mode, workspace = '') => {
      saveGenerationEndpoints(mode === 'empty' ? [] : mode === 'single' ? [image]
        : mode === 'groups' ? [image, { ...image, id: 'fixture-image-key2', label: '另一个图片分组' }] : [image, speech, video]);
      if (mode === 'corrupt') persistentStorage.setItem('codeghost.generation-endpoints.v1', 'bad-json');
      setView(previous => ({ mode, workspace, revision: previous.revision + 1 }));
    };
  }, []);
  return <><IconSprite />{view.mode === 'model-entry' ? <AppProvider><ModelEntry workspacePath={view.workspace} /></AppProvider>
    : view.mode === 'picker' ? <div className="generation-settings" style={{ width: 760, margin: 40 }}>
      <GenerationCredentialPicker endpoint={image} onChoose={patch => setPicked(JSON.stringify(patch))} /><output aria-label="引用配置结果">{picked}</output>
    </div> : <StudioFixture key={view.revision} workspacePath={view.workspace} />}
  </>;
}
function StudioFixture({ workspacePath }: { workspacePath: string }) {
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('codeghost:generation-studio', { detail: { prompt: '一只鹅骑自行车，动画电影质感' } }));
  }, []);
  return <WorkbenchPages context={{ workspacePath, sessionId: 'fixture-origin-session', mode: 'work' }}
    onComplete={message => fixture.messages.push(message)}>
    <main className="chat" style={{ padding: 24 }}><label>任务草稿<textarea aria-label="任务对话草稿" defaultValue="原有任务草稿" /></label>
      <ComposerAddMenu disabled={false} includeVideoAudio={false} prompt="一只鹅骑自行车，动画电影质感"
        onVideoAudioChange={() => {}} onAttach={() => {}} onReference={() => {}} onCommand={() => {}} />
    </main>
  </WorkbenchPages>;
}
function ModelEntry({ workspacePath }: { workspacePath: string }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  useEffect(() => {
    dispatch({ type: 'SET', payload: { providerId: 'oneapi', model: 'fixture-chat-model', mmProvider: 'oneapi-picture',
      modelSelectionExplicit: true, modalModels: true, modelPanelOpen: false } });
  }, [dispatch]);
  return <><WorkbenchPages context={{ workspacePath, sessionId: 'fixture-origin-session', mode: 'work' }}>
    <output aria-label="当前主聊天模型">{state.model}</output>
    <div className="composer-control-anchor" style={{ position: 'fixed', right: 32, bottom: 32 }}>
      <button onClick={() => dispatch({ type: 'SET', payload: { modalModels: false, modelPanelOpen: true } })}>打开入口模型列表</button>
      {state.modelPanelOpen && <ModelPanel />}
    </div>
    </WorkbenchPages>{state.modalModels && <ModalModels />}
  </>;
}
window.addEventListener('codeghost:generation-studio', event => { Object.assign(fixture, { lastMenuPrompt: (event as CustomEvent).detail.prompt }); });
const host = document.createElement('div'); host.id = 'app'; document.body.append(host);
createRoot(host).render(<React.StrictMode><Fixture /></React.StrictMode>);
