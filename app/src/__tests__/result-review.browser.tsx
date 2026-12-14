import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FilePreviewLayout } from '../components/FilePreviewLayout';
import { AppProvider } from '../store/store';
import { ResultTaskChanges } from '../components/ResultTaskChanges';
import { RightPanel } from '../components/RightPanel';
import { ResultChanges } from '../ideWorkbench/ResultChanges';
import { receiveReply } from '../ideWorkbench/protocol';
import '../design.css';
import '../components/composer-shared.css';

const text = '头部中文🙂\n' + ('const sample = 1; // body\n'.repeat(90_000)) + 'END_OF_LARGE_FILE';
const bytes = new TextEncoder().encode(text), calls: Array<{ command: string; args: any }> = [];
const model = { calls, failPage: false, diffFault: false, pending: undefined as undefined | (() => void), hold: false };
const files = [
  { path: 'large.md', status: 'unavailable', before: null, after: null, additions: null, deletions: null, truncated: true, reason: '单次比较达到预算' },
  ...['main.ts', 'script.js', 'style.css', 'helper.py'].map(path => ({ path, status: 'modified', before: 'old\n', after: 'new\n',
    additions: 1, deletions: 1, truncated: false, reason: null })),
];
const report = { runId: 'fixture-run', comparison: 'checkpoint-to-current', baselineStatus: 'available', files,
  recordedFiles: 5, comparedFiles: 4, unchangedFiles: 0, additions: 4, deletions: 4, countsExact: false, truncated: true,
  coverage: 'recorded-paths-only', limitation: '独立夹具', reason: null, reviewTargets: [] };
const page = (request: any) => {
  const revision = (request.side === 'before' ? 'b' : 'a').repeat(64);
  if (model.failPage) { model.failPage = false; throw Error('文件已变化，请重新打开'); }
  if (request.revision && request.revision !== revision) throw Error('文件修订不匹配');
  const offset = request.offset || 0, end = Math.min(bytes.length, offset + 32768);
  let chunk = bytes.slice(offset, end);
  while (chunk.length && (chunk.at(-1)! & 0xc0) === 0x80) chunk = chunk.slice(0, -1);
  let value: string;
  try { value = new TextDecoder('utf-8', { fatal: true }).decode(chunk); }
  catch { chunk = chunk.slice(0, -1); value = new TextDecoder('utf-8', { fatal: true }).decode(chunk); }
  const next = offset + chunk.length;
  return { text: value, offset, next: next < bytes.length ? next : null, totalBytes: bytes.length, revision };
};
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command: string, args: any = {}) => {
  calls.push({ command, args });
  if (command === 'get_task_changes') return report;
  if (command === 'read_task_file_page') {
    if (model.hold) { model.hold = false; return new Promise(resolve => { model.pending = () => resolve(page(args.request)); }); }
    return page(args.request);
  }
  return original(command, args);
};
window.codeghostPost = message => {
  if (message.type !== 'inspect') return;
  calls.push({ command: 'ide', args: message });
  const payload = message.payload as Record<string, any>;
  try {
    const data = payload.action === 'filePage' ? { page: page(payload) } : payload.action === 'diff'
      ? { file: model.diffFault ? { ...files[1], path: 'wrong.ts' } : files.find(file => file.path === payload.path) }
      : { report: { ...report, files: files.map(({ before: _before, after: _after, ...file }) => file) } };
    setTimeout(() => receiveReply({ id: String(message.id), data }), 0);
  } catch (error) { setTimeout(() => receiveReply({ id: String(message.id), error: String(error) }), 0); }
};
Object.assign(window, { __resultReviewFixture: model });
export function Fixture() {
  const [ide, setIde] = useState(false);
  return <AppProvider><div id="app" data-theme="dark" style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
    <button id="switch-host" onClick={() => setIde(value => !value)}>切换宿主</button>
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }}><FilePreviewLayout><main data-chat-preview-root style={{ position: 'relative', flex: 1, overflow: 'auto', padding: 16 }}>
      <p>完整正式结论保留。</p>{ide ? <ResultChanges workspacePath="D:/fixture" runId="fixture-run" running={false} />
        : <ResultTaskChanges workspacePath="D:/fixture" checkpointRunId="fixture-run" revision={0} />}
    </main></FilePreviewLayout><aside style={{ width: 300, display: 'flex' }}><RightPanel active /></aside></div>
  </div></AppProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
