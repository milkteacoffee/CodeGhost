import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../store/store';
import { LocalToolTransfer } from '../components/LocalToolTransfer';
import { transferFixture } from './local-tool-transfer.fixture';
declare global { interface Window { localToolTransferFixture: ReturnType<typeof transferFixture> & { errors: string[] } } }
export function mountLocalToolTransferFixture(mode: 'export' | 'import' = 'export') {
  const setup = transferFixture(mode); const previous = window.localToolTransferFixture;
  window.localToolTransferFixture = { ...setup, errors: previous?.errors ?? [] };
  if (!previous) { window.addEventListener('error',event=>window.localToolTransferFixture.errors.push(event.message));window.addEventListener('unhandledrejection',event=>window.localToolTransferFixture.errors.push(String(event.reason))); }
  const host=document.createElement('div');host.id='transfer-fixture';document.body.append(host);const root=createRoot(host);
  root.render(<StrictMode><AppProvider><LocalToolTransfer registrationId={mode==='export'?'a'.repeat(64):undefined} controller={setup.controller} onClose={()=>{root.unmount();host.remove();}} /></AppProvider></StrictMode>);
}
