import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TaskArtifacts } from '../components/TaskArtifacts';
import { WebBrowserSettings } from '../components/WebBrowserSettings';
import { IconSprite } from '../components/Icons';
import { getWebBrowserChoice, WEB_BROWSER_KEY } from '../api/webBrowser';
import { hydratePersistentKv, persistentStorage, flushPersistentKv } from '../api/persistentKv';
import { startProcess, liveProcessHandle } from '../api/processes';
import type { TaskArtifact } from '../api/artifacts';
import '../design.css';

await hydratePersistentKv();
const process = await startProcess('synthetic-preview-no-execution', [], undefined, false, undefined, undefined, 'D:/fixture/one');
const handle = liveProcessHandle(process.id)!;
const page: TaskArtifact = { id: 'page', kind: 'change', status: 'ok', path: '成果/鹈鹕 骑车 #1.html', title: '鹈鹕骑车', preview: 'html' };
export function Fixture() {
  const [workspace, setWorkspace] = useState('D:/fixture/one');
  const [disabled, setDisabled] = useState(false);
  const [scenario, setScenario] = useState('HTML');
  const [previewHandle, setPreviewHandle] = useState(handle);
  const artifact = scenario === 'Java' ? { ...page, id: 'java', path: 'Main.java', preview: 'text' as const }
    : scenario === 'PDF' ? { ...page, id: 'pdf', path: '报告.pdf', preview: undefined } : page;
  Object.assign(window, { __browserView: { setWorkspace, setDisabled, setScenario, choice: getWebBrowserChoice,
    unmount: () => appRoot.unmount(),
    clearChoice: async () => { persistentStorage.removeItem(WEB_BROWSER_KEY); await flushPersistentKv(); },
    restartPreview: async () => {
      const snapshot = await startProcess('synthetic-preview-no-execution', [], undefined, false, undefined, undefined, 'D:/fixture/one');
      setPreviewHandle(liveProcessHandle(snapshot.id)!);
    } } });
  return <><IconSprite /><main style={{ maxWidth: 880, margin: '0 auto', padding: 24 }}>
    <h1>网页成果打开 · 隔离合成验证</h1>
    <p>当前项目：{workspace} · {scenario} · {disabled ? '禁用' : '可操作'}；不运行项目、模型或真实浏览器命令。</p>
    <TaskArtifacts artifacts={[artifact]} workspacePath={workspace} completion={{ disabled, undoDisabled: true, undoReason: 'fixture',
      onUndo() {}, onContinue() {}, onPreparePreview() {}, previewUrl: scenario === 'Preview' ? 'http://localhost:5173/' : undefined,
      previewProcess: scenario === 'Preview' ? { handle: previewHandle, workspace: 'D:/fixture/one' } : undefined }} />
    <section style={{ marginTop: 32 }}><h2>设置中的独立配置入口</h2><WebBrowserSettings /></section>
  </main></>;
}
const appRoot = createRoot(document.getElementById('root')!);
appRoot.render(<Fixture />);
