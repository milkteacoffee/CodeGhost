import { createRoot } from 'react-dom/client';
import { DailyMemorySettings } from '../components/DailyMemorySettings';
import { SessionProjectPicker } from '../components/SessionProjectPicker';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import { AppProvider } from '../store/store';

export function mountMemoryBoundaryFixture(workspacePath: string) {
  const host = document.createElement('div');
  document.getElementById('app')!.append(host);
  const root = createRoot(host);
  root.render(<DailyMemorySettings workspacePath={workspacePath} onSaved={() => {}} />);
  return () => { root.unmount(); host.remove(); };
}

export function mountPickerBoundaryFixture() {
  const host = document.createElement('div');
  document.getElementById('app')!.append(host);
  const root = createRoot(host);
  root.render(<SessionProjectPicker projects={[]} onBrowse={async () => { throw { kind: 'fixture' }; }}
    onConfirm={async () => false} onDismiss={() => {}} />);
  return () => { root.unmount(); host.remove(); };
}

export function mountEmbeddedActivityFixture() {
  const host = document.createElement('div');
  document.getElementById('app')!.append(host);
  const root = createRoot(host);
  root.render(<AppProvider><DevelopmentActivity embedded activity={{ runId: 1, workspacePath: 'D:/fixture/boundary-project',
    phase: 'thinking', detail: '合成进行中', ended: false, startedAt: Date.now(), updatedAt: Date.now(),
    entries: [], omittedEntries: 0, failedTools: 0, blockedTools: 0 }} /></AppProvider>);
  return () => { root.unmount(); host.remove(); };
}
