import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { AppProvider, useAppDispatch, useAppState } from '../store/store';
import { ModalModels } from '../components/ModalModels';
import { ComposerModelControl } from '../components/ComposerControls';
import { ProviderAvatar } from '../components/ProviderAvatar';
import { ProviderBrandIcon } from '../components/ProviderBrandIcon';
import { ProviderIcon } from '../components/ProviderIcon';
import { ModelBrandIcon } from '../components/ModelBrandIcon';
import { LocalModelSettings } from '../components/LocalModelSettings';
import { IconSprite } from '../components/Icons';
import { PROVIDERS } from '../data/providers';
import { saveProviderOverride } from '../api/providerConfig';
import { hydratePersistentKv } from '../api/persistentKv';
import { resolveAppearance } from '../api/appearance';
import { Settings } from '../ideWorkbench/Settings';
import type { ProviderConfiguration, WorkbenchSettings } from '../ideWorkbench/protocol';
import '../design.css';

const ide = new URLSearchParams(location.search).has('ide');
if (ide) {
  await import('../ideWorkbench/workbench.css');
  await import('../ideWorkbench/narrow-layout.css');
}
await hydratePersistentKv();
const RELAYS = [
  { id: 'oneapi', name: 'deepkey.top' },
  { id: 'siliconflow', name: '硅基流动' },
  { id: 'oneapi-three', name: '3hdmx.com' },
];
for (const relay of RELAYS) {
  saveProviderOverride(relay.id, { displayName: relay.name, baseUrl: 'https://fixture.example/v1',
    enabled: true, protocol: 'openai', models: ['fixture-model'], flagshipModel: 'fixture-model' });
}
const settings: WorkbenchSettings = { executable: '', nodeExecutable: '', proxy: '', noProxy: '',
  theme: 'dark', language: 'zh-CN', fontSize: 14, accent: '#54a8ef', maxMinutes: 30, permissionMode: 'confirm-changes' };
const configuration: ProviderConfiguration = { revision: 'fixture', providers: RELAYS.map(relay => ({
  ...relay, enabled: true, hasKey: true, baseUrl: 'https://fixture.example/v1', protocol: 'openai', models: [],
  ...(relay.id === 'oneapi' ? { name: 'deepkey.top · 默认分组', brandId: relay.id, avatarName: relay.name } : {}),
})), availableProviders: [...PROVIDERS.filter(provider => provider.type === 'official'), ...RELAYS.map(relay => ({
  ...relay, ...(relay.id === 'oneapi' ? { name: 'deepkey.top · 默认分组', brandId: relay.id, avatarName: relay.name } : {}),
}))] };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM1sAAAAASUVORK5CYII=';
const fixture = { ready: false, currentProvider: '', busy: false, setTheme: (_value: string) => {}, mode: (_value: string) => {}, logo: (_value: string) => {}, PNG };
Object.assign(window, { __providerAvatars: fixture });

export function ProviderAvatarFixture() {
  const dispatch = useAppDispatch();
  const state = useAppState(['providerId', 'model']);
  const [theme, setTheme] = useState('dark');
  const [mode, setMode] = useState('settings');
  const [logo, setLogo] = useState(PNG);
  useEffect(() => {
    dispatch({ type: 'SET', payload: { mmProvider: 'oneapi', providerId: 'oneapi', model: 'fixture-model' } });
    fixture.ready = true; fixture.setTheme = setTheme; fixture.mode = setMode; fixture.logo = setLogo;
  }, [dispatch]);
  useEffect(() => { fixture.currentProvider = state.providerId; }, [state.providerId]);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return <div id="app" data-theme={theme} className={ide ? 'ide-workbench' : ''}
    style={{ ...(ide ? {} : resolveAppearance({ themeMode: theme === 'light' ? 'light' : 'dark',
      themeColor: 'default', accentColor: '#91baff' })), display: 'block', overflow: 'auto', padding: ide ? 0 : 24, background: 'var(--canvas)' }}>
    <IconSprite />
    {ide ? <Settings initial={settings} configuration={configuration} onConfiguration={() => {}} onClose={() => {}} />
      : <main className="settings-workspace modal-settings" style={{ display: 'block', position: 'static', width: '100%', height: 'auto', maxWidth: 900, margin: 'auto' }}>
        {mode === 'settings' && <ModalModels />}
        {mode === 'local' && <LocalModelSettings onBusy={busy => { fixture.busy = busy; }} />}
        {mode === 'picker' && <div className="composer-tools"><ComposerModelControl
          selection={{ providerId: state.providerId, model: state.model }} label={state.model} /></div>}
        <div id="avatar-gallery" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, padding: '24px 0' }}>
          {Array.from({ length: 30 }, (_, index) => <span key={index} className="tone-sample"><ProviderAvatar name={'渠道' + index} /></span>)}
          <span id="custom-logo"><ProviderAvatar name="deepkey.top" logoSrc={logo} size={24} /></span>
          <span id="missing-name"><ProviderAvatar /></span>
          <span id="unsafe-logo"><ProviderAvatar name="安全回退" logoSrc="https://unrequested.example/logo.png" /></span>
          {PROVIDERS.filter(provider => provider.type === 'official').map(provider =>
            <span className="color-sample" key={provider.id}><ProviderBrandIcon providerId={provider.id} /></span>)}
          <span className="color-sample"><ProviderIcon provider="ollama" /></span>
          <span id="mono-samples" style={{ display: 'inline-flex', gap: 12, color: '#a75eab' }}>
            <ProviderIcon provider="ollama" variant="mono" /><ProviderIcon provider="deepseek" variant="mono" />
            <ProviderIcon provider="oneapi-mono" name="中转" variant="mono" />
          </span>
          <span id="model-color-samples" style={{ display: 'inline-flex', gap: 12 }}>
            {['gpt-4o', 'claude-opus', 'gemini-pro', 'deepseek-chat', 'qwen3:8b', 'minimax-m2'].map(model =>
              <ModelBrandIcon key={model} modelId={model} size={16} />)}
          </span>
        </div>
      </main>}
  </div>;
}

const root = document.createElement('div'); document.body.append(root);
createRoot(root).render(<AppProvider><ProviderAvatarFixture /></AppProvider>);
