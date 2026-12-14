import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ExecutionLogNotice, ExecutionLogSettings } from '../components/ExecutionLogSettings';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { IconSprite } from '../components/Icons';
import { beginExecutionLog, flushExecutionLogs, initializeExecutionLogging } from '../api/executionLog';
import type { ExecutionLogStatus } from '../api/executionLog';
import '../design.css';

const initial: ExecutionLogStatus = { directory: 'D:\\synthetic\\CodeGhost\\log', defaultDirectory: 'D:\\synthetic\\CodeGhost\\log', configured: false,
  active: true, lastError: null, fileCount: 1, totalBytes: 512, retentionDays: 14, maxTotalBytes: 40 * 1024 * 1024 };
const fixture = {
  status: { ...initial }, calls: [] as Array<{ command: string; args: Record<string, unknown> }>, logs: [] as unknown[],
  directory: null as string | null, exportPath: null as string | null, failChoose: false, failConfigure: false, failExport: false,
  failStatus: false, failSaveDialog: false, failAppend: false, savedInactive: false, skippedRecords: 0,
  change: (_view: string, _configured = false) => {},
  samples: async () => {
    const request = beginExecutionLog('model', 'request', { providerId: 'private-provider', model: 'private-model', sessionId: 'private-session', protocol: 'responses' });
    request.finish('failure', { error: new Error('API_401 prompt=synthetic-secret https://private.example.test') });
    const operation = beginExecutionLog('tool', 'read_file', { sessionId: 'private-session' });
    operation.finish('failure', { error: new Error('is a directory D:/private-project/plan') });
    await flushExecutionLogs().catch(() => undefined);
  },
};
const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  fixture.calls.push({ command, args });
  if (command === 'execution_log_status') { if (fixture.failStatus) throw new Error('synthetic unavailable'); return { ...fixture.status }; }
  if (command === 'append_execution_logs') { if (fixture.failAppend) throw new Error('synthetic full disk'); fixture.logs.push(...args.events as unknown[]); return null; }
  if (command === 'configure_execution_log') {
    if (fixture.failConfigure) throw new Error('无写入权限（合成故障）');
    fixture.status.directory = String(args.directory); fixture.status.configured = true; fixture.status.active = !fixture.savedInactive;
    fixture.status.lastError = fixture.savedInactive ? '设置已保存，但文件写入失败（合成故障）' : null;
    return { ...fixture.status };
  }
  if (command === 'export_execution_logs') {
    if (fixture.failExport) throw new Error('目标已存在或磁盘空间不足（合成故障）');
    return { fileCount: 2, eventCount: fixture.logs.length, skippedRecords: fixture.skippedRecords, bytes: 1024 };
  }
  if (command === 'plugin:dialog|open') { if (fixture.failChoose) throw new Error('synthetic chooser failure'); return fixture.directory; }
  if (command === 'plugin:dialog|save') { if (fixture.failSaveDialog) throw new Error('synthetic save dialog failure'); return fixture.exportPath; }
  throw new Error('Unsupported synthetic IPC: ' + command);
};
Object.assign(window, { __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 }, __executionLogFixture: fixture });
initializeExecutionLogging();
export function BrokenComponent(): React.ReactNode { throw new Error('synthetic-private-render-error'); }
export function Preview() {
  const [view, setView] = useState('notice');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    fixture.change = (next, configured = false) => {
      fixture.status = { ...initial, configured }; fixture.failChoose = false; fixture.failConfigure = false; fixture.failExport = false;
      fixture.failStatus = false; fixture.failSaveDialog = false; fixture.savedInactive = false; fixture.skippedRecords = 0;
      setView(next); setRevision(value => value + 1);
    };
    return () => { fixture.change = () => {}; };
  }, []);
  return <main id="app" style={{ maxWidth: 980, margin: '32px auto', padding: 24, background: 'var(--canvas)', color: 'var(--ink)' }} key={revision}><IconSprite /><h1>执行日志 · 桌面验证</h1>
    <textarea aria-label="不受日志故障影响的草稿" style={{ width: '100%', marginTop: 400 }} />
    <button className="btn" type="button" onClick={() => setView('settings')}>打开日志设置</button>
    {view === 'notice' && <ExecutionLogNotice onOpenSettings={() => setView('settings')} />}
    {view === 'settings' && <ExecutionLogSettings productVersion="v0.0.0.999" />}
    {view === 'boundary' && <ErrorBoundary fallback={<p role="alert">合成界面错误已隔离</p>}><BrokenComponent /></ErrorBoundary>}
  </main>;
}
createRoot(document.body.appendChild(document.createElement('div'))).render(<Preview />);
