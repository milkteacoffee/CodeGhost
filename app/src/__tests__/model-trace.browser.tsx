import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ModelTraceNotice, ModelTraceSettings } from '../components/ModelTraceSettings';
import { IconSprite } from '../components/Icons';
import { modelTraceFetch } from '../api/modelTraceTransport';
import type { ModelTracePolicy } from '../api/modelTrace';
import '../design.css';

const fixture = {
  policy: { mode: 'off', retentionDays: 30 } as ModelTracePolicy,
  calls: [] as Array<{ command: string; args: Record<string, unknown> }>,
  exportPath: null as string | null, failStatus: false, failConfigure: false, failExport: false, failAppend: false,
  remount: () => {},
  sample: async () => {
    const response = await modelTraceFetch('https://fixture.invalid/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'synthetic-task' }] }),
    }, async () => new Response('synthetic-result'));
    return response.text();
  },
};
const status = () => ({ ...fixture.policy, directory: 'D:/synthetic/app-data/model-trace',
  fileCount: fixture.calls.filter(call => call.command === 'append_model_trace').length,
  totalBytes: 1024, maxTotalBytes: 128 * 1024 * 1024, maxFiles: 4000 });
const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  fixture.calls.push({ command, args });
  if (command === 'model_trace_status') { if (fixture.failStatus) throw new Error('fixture-status'); return status(); }
  if (command === 'model_trace_policy') return { ...fixture.policy };
  if (command === 'configure_model_trace') {
    if (fixture.failConfigure) throw new Error('fixture-configure');
    const policy = args.policy as ModelTracePolicy;
    if (policy.mode === 'content' && !args.contentAcknowledged) throw new Error('fixture-no-consent');
    fixture.policy = { ...policy }; return status();
  }
  if (command === 'append_model_trace') { if (fixture.failAppend) throw new Error('fixture-disk-full'); return null; }
  if (command === 'plugin:dialog|save') return fixture.exportPath;
  if (command === 'export_model_trace') {
    if (fixture.failExport) throw new Error('fixture-export');
    return { events: 3, bytes: 1024 };
  }
  throw new Error('Unsupported fixture IPC: ' + command);
};
Object.assign(window, { __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 }, __modelTraceFixture: fixture });

export function Preview() {
  const [revision, setRevision] = useState(0);
  fixture.remount = () => setRevision(value => value + 1);
  return <main id="app" data-theme="dark" style={{ minHeight: '100vh', background: 'var(--canvas)', color: 'var(--ink)', overflow: 'auto' }}>
    <IconSprite />
    <div style={{ width: '100%', maxWidth: 960, margin: 'auto', padding: 24, boxSizing: 'border-box' }} key={revision}>
      <ModelTraceNotice onOpenSettings={() => document.querySelector('section')?.scrollIntoView()} />
      <ModelTraceSettings productVersion="v0.0.3.11" />
      <textarea aria-label="正常开发草稿" placeholder="审计不影响开发" style={{ width: '100%', minHeight: 80, background: 'var(--surface-1)', color: 'var(--ink)' }} />
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
