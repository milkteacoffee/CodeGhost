import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { hydratePersistentKv } from '../api/persistentKv';
import { LanguageSupportSettings } from '../components/LanguageSupportSettings';
import { UsageReservationsPanel } from '../components/UsageReservationsPanel';
import '../design.css';

const host = document.createElement('div');
host.id = 'app';
host.style.height = 'auto';
host.style.minHeight = '100vh';
document.body.append(host);
const root = createRoot(host);

export function InteractionHelpFixture() {
  const [workspace, setWorkspace] = React.useState('');
  Object.assign(window, { __helpView: { setWorkspace, unmount: () => root.unmount() } });
  return <main style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', maxWidth: 1040, padding: 24, margin: '0 auto' }}>
    <h1>交互帮助隔离夹具</h1>
    <p>实际组件与预算逻辑；仅原生传输为内存模拟，不接入模型或用户配置。</p>
    <input aria-label="外部焦点" />
    <LanguageSupportSettings workspacePath={workspace} />
    <UsageReservationsPanel />
  </main>;
}

await hydratePersistentKv();
root.render(<InteractionHelpFixture />);
