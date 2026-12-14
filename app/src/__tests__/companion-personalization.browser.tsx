import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch } from '../store/store';
import { IconSprite } from '../components/Icons';
import { CodingCompanion } from '../components/CodingCompanion';
import { PersonalizationSettings } from '../components/PersonalizationSettings';
import { DataSyncSettings } from '../components/DataSyncSettings';
import { workProfileCommand, type WorkProfileCommand } from '../api/workProfileCommands';
import { SettingsWorkspaceFrame } from '../components/SettingsWorkspaceFrame';
import { Settings } from '../ideWorkbench/Settings';
import { receiveReply, type ProviderConfiguration, type WorkbenchSettings } from '../ideWorkbench/protocol';
import { personalizationCommand, type PersonalizationCommand, type PersonalizationTransport } from '../api/personalizationCommands';
import { ideConfiguration } from '../api/ideConfiguration';
import { hydratePersistentKv } from '../api/persistentKv';
import { publishCompanionDraft } from '../api/companionAwareness';
import { agentActivities } from '../api/agentActivity';
import { PERSONALIZATION_CHANGED } from '../api/personalization';
import { ExecutionModeMenu } from '../components/ExecutionModeMenu';
import '../components/composer-shared.css';
import { GitRemoteControls } from '../components/GitRemoteControls';
import '../design.css';
import '../ideWorkbench/workbench.css';

await hydratePersistentKv();
const tracedTransport: PersonalizationTransport = async input => {
  const trace = (window as unknown as { __personalizationFixture: { operations?: unknown[] } }).__personalizationFixture;
  trace.operations ??= []; trace.operations.push(input);
  return personalizationCommand(input);
};
window.codeghostPost = message => {
  if (message.type === 'workProfileFile') {
    const fixture = (window as unknown as { __personalizationFixture: { exported?: string } }).__personalizationFixture;
    if (message.action === 'save') { fixture.exported = String(message.content); }
    receiveReply({ id: String(message.id), data: message.action === 'read' ? { content: fixture.exported } : {} }); return;
  }
  if (message.type !== 'inspect') { return; }
  const payload = message.payload as { action?: string; request?: PersonalizationCommand | WorkProfileCommand };
  const operation = payload?.action === 'personalization' ? tracedTransport(payload.request! as PersonalizationCommand)
    : payload?.action === 'workProfiles' ? workProfileCommand(payload.request! as WorkProfileCommand)
    : ideConfiguration(payload as Parameters<typeof ideConfiguration>[0]);
  void operation.then(data => receiveReply({ id: String(message.id), data }),
    cause => receiveReply({ id: String(message.id), error: String(cause.message) }));
};
const initial: WorkbenchSettings = { executable: 'fixture', nodeExecutable: '', proxy: '', noProxy: '', theme: 'dark',
  language: 'zh-CN', fontSize: 13, accent: '#3ec6ff', maxMinutes: 10, permissionMode: 'confirm-changes' };

function Fixture() {
  const dispatch = useAppDispatch();
  const [page, setPage] = useState<'workspace' | 'persona' | 'companion' | 'sync'>('workspace');
  const [configuration, setConfiguration] = useState<ProviderConfiguration>();
  const guard = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const [draft, setDraft] = useState('');
  const [permission, setPermission] = useState('plan');
  const ide = new URLSearchParams(location.search).has('ide');
  const navigate = async (next: typeof page) => { if (!guard.current || await guard.current()) { setPage(next); } };
  useEffect(() => { void ideConfiguration().then(value => setConfiguration(value as unknown as ProviderConfiguration)); }, []);
  return <main id="app" data-theme="dark" style={{ height: '100vh', display: 'block', overflow: 'auto' }}><IconSprite />
    {page === 'workspace' ? <div style={{ padding: 32 }}>
      <h1>独立交互夹具</h1><p>主对话和文件内容在此保持可见。</p>
      <ExecutionModeMenu value={permission} onChange={setPermission} ide={ide} />
      <GitRemoteControls workspacePath="D:/isolated-companion" transport={async (command, input, signal) => {
        const fixture = (window as unknown as { __personalizationFixture: { gitCalls?: unknown[]; gitFailure?: boolean; gitSlow?: boolean } }).__personalizationFixture;
        fixture.gitCalls ??= []; fixture.gitCalls.push({ command, input });
        if (fixture.gitFailure) { throw new Error('fixture Git failure'); }
        if (fixture.gitSlow) { await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 10000); signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('fixture Git stopped')); }, { once: true });
        }); }
        return 'fixture Git completed';
      }} />
      <label>主任务输入<textarea aria-label="主任务输入" value={draft} onChange={event => {
        setDraft(event.target.value); publishCompanionDraft('work:fixture', event.target.value);
      }} /></label>
      <button onClick={() => void navigate('companion')}>打开精灵设置</button><button onClick={() => void navigate('persona')}>打开个性化风格</button>
      <button onClick={() => { const handle = agentActivities.begin('work:fixture', 'D:/isolated-companion');
        handle.publish({ phase: 'running', detail: '合成命令运行' }); setTimeout(() => handle.finish('done', '合成结束'), 200); }}>合成成功</button>
      <button onClick={() => { const handle = agentActivities.begin('work:fixture', 'D:/isolated-companion');
        handle.publish({ phase: 'running', detail: '合成命令运行' }); setTimeout(() => handle.finish('error', '合成失败'), 200); }}>合成失败</button>
      <CodingCompanion sessionKey="work:fixture" onSettings={() => void navigate('companion')} />
    </div> : ide && configuration ? <div className="ide-workbench" style={{ height: '100%' }}><Settings initial={initial}
      configuration={configuration} onConfiguration={setConfiguration} onClose={() => {
        window.dispatchEvent(new Event(PERSONALIZATION_CHANGED)); setPage('workspace');
      }} initialTab={page === 'persona' ? '个性化' : page === 'sync' ? '数据同步' : '编码精灵'} workspacePath="D:/isolated-companion" /></div>
      : <SettingsWorkspaceFrame selected={page} onSelect={next => {
        if (next === 'persona' || next === 'companion' || next === 'sync') { void navigate(next); }
      }} onBack={() => void navigate('workspace')}>
        {page === 'sync' ? <DataSyncSettings /> : <PersonalizationSettings section={page} transport={tracedTransport} onBeforeLeave={value => { guard.current = value; }}
          onMainModel={target => dispatch({ type: 'SET', payload: { ...target, modelSelectionExplicit: true } })} />}
      </SettingsWorkspaceFrame>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<AppProvider><Fixture /></AppProvider>);
