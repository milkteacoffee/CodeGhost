import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { AppProvider, useAppState } from '../store/store';
import { hydratePersistentKv, syncExternalPersistentItems, persistenceIssues } from '../api/persistentKv';
import { Sidebar } from '../components/Sidebar';
import { IconSprite } from '../components/Icons';
import '../design.css';

await hydratePersistentKv();
Object.assign(window, { __syncDesktopStorage: syncExternalPersistentItems, __syncDesktopIssues: persistenceIssues });
export function DesktopSyncFixture() {
  const state = useAppState(['sessions', 'providerId', 'model', 'sessionId']);
  const [draft, setDraft] = useState('');
  useEffect(() => { Object.assign(window, { __desktopState: state }); }, [state]);
  return <main style={{ padding: 20, maxWidth: 440 }}><IconSprite /><h1>桌面共享会话</h1>
    <Sidebar />
    <label>桌面草稿<textarea aria-label="桌面草稿" value={draft} onChange={event => setDraft(event.target.value)} /></label>
    <p data-testid="current-model">{state.providerId} / {state.model}</p>
  </main>;
}
const root = createRoot(document.getElementById('app')!);
Object.assign(window, { __unmountDesktopSync: () => root.unmount() });
root.render(<AppProvider><DesktopSyncFixture /></AppProvider>);
