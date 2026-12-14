import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppState, type Action, type AppState } from '../store/store';
import { hydratePersistentKv, persistentStorage, flushPersistentKv } from '../api/persistentKv';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfigStore';
import { getGenerationEndpoints, saveGenerationEndpoints } from '../api/generation/registry';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { ErrorBoundary } from '../components/ErrorBoundary';
import type { GenerationEndpoint } from '../api/generation/types';
import type { Session } from '../data/types';
import { getAgentSettings, newCustomAgent, saveAgentSettings } from '../api/agentSettings';
import '../design.css';

const workspacePath = 'D:/fixture/interaction-project';
const sessions: Session[] = ['origin', 'other'].map(id => ({ id: 'multimodal-' + id, title: '合成会话 ' + id,
  model: 'fixture-chat', time: '2026-11-03', status: 'done', badge: ['done', '已完成'], meta: '合成模型路由夹具',
  workspacePath, files: [], chips: [], messages: [{ t: 'agent', id: 'fixture-' + id, text: '合成对话，不访问真实模型。', time: '12:00' }] }));
const image: GenerationEndpoint = { id: 'routing-image', label: '合成图片密钥组', kind: 'image', shape: 'openai-images',
  baseUrl: 'https://relay.example.test/v1', models: ['gpt-image-1.5'], providerId: 'oneapi-image', enabled: true, verified: false };
const speech: GenerationEndpoint = { ...image, id: 'routing-speech', label: '合成语音密钥组', providerId: 'oneapi',
  kind: 'audio-speech', shape: 'openai-speech', models: ['alias-speech'], limits: { voices: ['alloy'] } };
const video: GenerationEndpoint = { ...image, id: 'routing-video', label: '合成视频密钥组', providerId: 'oneapi',
  kind: 'video', shape: 'custom', models: ['alias-video'], custom: { route: '/create-video', auth: 'bearer',
    body: { model: '$model', prompt: '$prompt' }, output: { encoding: 'base64', field: 'data.content' } } };
const sfx: GenerationEndpoint = { ...video, id: 'routing-sfx', label: '合成音效密钥组', kind: 'audio-sfx', models: ['alias-sfx'] };
await hydratePersistentKv();
saveProviderOverride('oneapi', { displayName: '合成中转', baseUrl: image.baseUrl, protocol: 'openai',
  models: ['fixture-chat', 'gpt-image-1.5', 'alias-video', 'alias-speech', 'alias-sfx', 'vision-chat'], flagshipModel: 'fixture-chat',
  modelCapabilities: { 'alias-video': { outputType: 'video' }, 'alias-speech': { outputType: 'audio-speech' },
    'alias-sfx': { outputType: 'audio-sfx' }, 'vision-chat': { vision: true, audioInput: true } } });
saveProviderOverride('oneapi-image', { parentProviderId: 'oneapi', groupName: '图片专用组', models: ['gpt-image-1.5'] });
saveGenerationEndpoints([image, speech, video, sfx]);
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: sessions }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'oneapi', model: 'fixture-chat',
  modelSelectionExplicit: true, sidebarCollapsed: false, reviewCollapsed: true, themeMode: 'dark' }));
setAutoUpdateCheck(false); await flushPersistentKv();
saveAgentSettings({ ...getAgentSettings(), customAgents: [{ ...newCustomAgent(), id: 'synthetic-agent', name: '合成只读助手',
  providerId: 'oneapi', model: 'fixture-chat', allowedTools: ['read_file'] }] });

declare global {
  interface Window { __multimodal: { dispatch: (action: Action) => void; read: () => AppState;
    provider: typeof getProviderOverride; endpoints: typeof getGenerationEndpoints; saveEndpoints: typeof saveGenerationEndpoints;
    saveProvider: typeof saveProviderOverride; flush: typeof flushPersistentKv } }
}
export function Controller() {
  const state = useAppState(); const dispatch = useAppDispatch();
  useEffect(() => {
    window.__multimodal = { dispatch, read: () => state, provider: getProviderOverride, endpoints: getGenerationEndpoints,
      saveEndpoints: saveGenerationEndpoints, saveProvider: saveProviderOverride, flush: flushPersistentKv };
  }, [dispatch, state]);
  useEffect(() => { dispatch({ type: 'SET', payload: { sessionId: sessions[0].id, workspacePath } }); }, [dispatch]);
  return null;
}
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<ErrorBoundary><AppProvider><Controller /><Shell /></AppProvider></ErrorBoundary>);
