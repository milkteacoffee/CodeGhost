import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch, useAppState } from '../store/store';
import { IconSprite } from '../components/Icons';
import { TopBar } from '../components/TopBar';
import { Sidebar } from '../components/Sidebar';
import { Chat } from '../components/Chat';
import { Review } from '../components/Review';
import { ModalSettings, ModalCtx, Toast } from '../components/Modals';
import { ModalModels } from '../components/ModalModels';
import { ModalApproval } from '../components/ModalApproval';
import { ModelDialogFallback } from '../components/ModelDialogFallback';
import { DialogReturnFocusProvider } from '../components/DialogReturnFocus';
import { CommandPalette } from '../components/CommandPalette';
import { useDialogFocus } from '../components/useDialogFocus';
import { GENERATION_PRESETS, getGenerationEndpoints, saveGenerationEndpoints } from '../api/generation/registry';
import { BoundedSelect } from '../components/BoundedSelect';
import { ReferenceAutocomplete } from '../components/ReferenceAutocomplete';
import { CommandAutocomplete } from '../components/CommandAutocomplete';
import { getAgentSettings, saveAgentSettings, newAgentHook, newCustomAgent, newMcpServer, newLanguageServer, newUserCommand } from '../api/agentSettings';
import { getConfiguredProviderIds, getProviderOverride, saveProviderOverride } from '../api/providerConfig';
import { PasteConfigPanel } from '../components/PasteConfigPanel';
import { CodingCompanion } from '../components/CodingCompanion';
import { setSettingsAdvanced } from '../api/settingsViewPrefs';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { persistentStorage } from '../api/persistentKv';
import { restoreKnowledgeDraft } from '../api/knowledgeEditor';
import type { Session } from '../data/types';
import type { SlashCommand } from '../api/commands';
import '../design.css';

const LONG = '合成边界验收长文本_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789_'.repeat(3);
const models = Array.from({ length: 30 }, (_, n) => `fixture-model-${String(n).padStart(2, '0')}-${LONG}`);
const settings = getAgentSettings();
const servers = Array.from({ length: 3 }, (_, n) => ({ ...newMcpServer(), id: `fixture-mcp-${n}`, name: `合成 MCP ${n} ${LONG}`, endpoint: 'fixture-command', enabled: true, autoConnect: false }));
const agents = Array.from({ length: 3 }, (_, n) => ({ ...newCustomAgent(), id: `fixture-agent-${n}`, name: `合成 Agent ${n} ${LONG}`, description: LONG, instructions: LONG, providerId: 'openai', model: models[n], enabled: true }));
const hooks = (['command', 'http', 'mcp_tool', 'prompt', 'agent'] as const).map((kind, n) => ({ ...newAgentHook(), id: `fixture-hook-${n}`, name: `合成 Hook ${n} ${LONG}`, kind, enabled: false, mcpServerId: servers[0].id, agentProfileId: agents[0].id, command: kind === 'http' ? 'https://fixture.invalid/hook' : 'fixture-never-execute', promptText: LONG }));
const commands = Array.from({ length: 12 }, (_, n) => ({ ...newUserCommand(), id: `fixture-command-${n}`, name: `fixture-${String(n).padStart(2, '0')}`, description: LONG, prompt: LONG, enabled: true }));
const sessions: Session[] = Array.from({ length: 8 }, (_, n) => ({ id: `fixture-session-${n}`, title: `合成会话 ${n} ${LONG}`, model: models[0], time: '2026-10-20', status: 'done', badge: ['done', '已完成'], meta: LONG, chips: [], messages: [], files: [], workspacePath: 'D:/fixture/project', workspaceKind: 'project' }));

// 本页面只使用新建浏览器上下文的数据；原生入口由运行器内存模块阻断。
saveAgentSettings({ ...settings, customAgents: agents, mcpServers: servers, hooks, userCommands: commands,
  languageServers: Array.from({ length: 3 }, (_, n) => ({ ...newLanguageServer(), id: `fixture-lsp-${n}`, name: LONG, enabled: false })) });
for (const id of ['openai', 'anthropic', 'deepseek']) saveProviderOverride(id, { enabled: true, models, flagshipModel: models[0], baseUrl: 'https://fixture.invalid/v1' });
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: sessions }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'openai', model: models[0], ctxMax: 200000, themeMode: 'dark', reviewCollapsed: true, recentWorkspacePaths: Array.from({ length: 8 }, (_, n) => `D:/fixture/project-${n}/${LONG}`) }));
saveGenerationEndpoints(GENERATION_PRESETS.slice(0, 3).map((endpoint, n) => ({ ...structuredClone(endpoint), id: `fixture-generation-${n}`, label: `合成生成端点 ${n} ${LONG.slice(0, 80)}`, enabled: false })));
setSettingsAdvanced(true);
setAutoUpdateCheck(false);

type Scene = '' | 'approval' | 'fallback' | 'select' | 'reference' | 'slash' | 'paste' | 'companion';
type SafeSnapshot = { ctxMax: number; theme: string; exec: string; model: string; sessionAgentId?: string; configuredProviders: number; agent: ReturnType<typeof getAgentSettings>; providers: Record<string, ReturnType<typeof getProviderOverride>>; generation: ReturnType<typeof getGenerationEndpoints>; storage: Record<string, unknown>; selected: string; refFocused: boolean };
declare global { interface Window { __boundariesRead: () => SafeSnapshot; __boundaryBackend: { calls: string[]; blocked: string[] }; } }

export function Fixture() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const [drawer, setDrawer] = useState(false);
  const [scene, setScene] = useState<Scene>('');
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState('');
  const [position, setPosition] = useState({ x: 8, y: 100 });
  const selectRef = useRef<HTMLButtonElement>(null);
  const selectDialogRef = useDialogFocus<HTMLDivElement>(scene === 'select', () => setScene(''));
  useEffect(() => { dispatch({ type: 'SET', payload: { sessionId: sessions[0].id, workspacePath: 'D:/fixture/project', sidebarCollapsed: innerWidth <= 900 } }); }, [dispatch]);
  useEffect(() => {
    window.__boundariesRead = () => ({ ctxMax: state.ctxMax, theme: state.themeMode, exec: state.exec, model: state.model,
      sessionAgentId: state.sessions[state.mode].find(item => item.id === state.sessionId)?.agentId, configuredProviders: getConfiguredProviderIds().length,
      agent: getAgentSettings(), generation: getGenerationEndpoints(), providers: Object.fromEntries(['openai', 'anthropic', 'deepseek'].map(id => [id, getProviderOverride(id)])),
      knowledgeDraft: restoreKnowledgeDraft('D:/fixture/project'),
      storage: Object.fromEntries(Object.keys(localStorage).filter(key => /^codeghost\.(prefs|agent-settings|provider-config|model-routing|generation|locale|loginBrowser|usage|budget|search)/.test(key)).map(key => {
        const value = localStorage.getItem(key)!; try { return [key, JSON.parse(value)]; } catch { return [key, value]; }
      })), selected, refFocused: document.activeElement === selectRef.current });
  }, [state, selected]);
  const reset = () => { setScene(''); setRevision(value => value + 1); dispatch({ type: 'SET', payload: { modalCtx: false, modalModels: false, modalSettings: false, execPanelOpen: false, modelPanelOpen: false, sidebarCollapsed: innerWidth <= 900, toast: null } }); };
  const openScene = (next: Scene) => { reset(); setScene(next); setDrawer(false); setPosition({ x: Math.max(8, innerWidth - 252), y: innerHeight - 70 }); };
  const openModal = (key: 'modalCtx' | 'modalSettings' | 'modalModels') => { reset(); dispatch({ type: 'SET', payload: { [key]: true } }); setDrawer(false); };
  const closeScene = () => setScene('');
  const suppliedCommands: SlashCommand[] = commands.map(item => ({ name: item.name, description: item.description, prompt: item.prompt, source: 'user' }));
  return <div id="app" data-theme={state.themeMode} data-fixture-ready="true">
    <IconSprite />
    <div key={revision} style={{ display: 'contents' }}><TopBar /><div className="body">
      {!state.sidebarCollapsed && <div className="sidebar-column" id="sidebar-panel"><Sidebar /></div>}<Chat />
      {!state.reviewCollapsed && <div className="review-column"><Review /></div>}
    </div></div>
    <aside aria-label="浏览器验收控件" onMouseDown={event => event.stopPropagation()} style={{ position: 'fixed', zIndex: 99990, left: 2, bottom: 2, maxWidth: 'calc(100vw - 4px)', fontSize: 11 }}>
      <button type="button" onClick={() => setDrawer(value => !value)}>验收控件</button>
      {drawer && <nav style={{ background: '#202632', color: '#fff', display: 'flex', flexWrap: 'wrap', maxWidth: 300 }}>
        <button onClick={() => { reset(); setDrawer(false); }}>重置界面</button>
        <button onClick={() => openModal('modalSettings')}>打开设置</button><button onClick={() => openModal('modalCtx')}>打开对话用量</button><button onClick={() => openModal('modalModels')}>打开模型中心</button>
        {(['approval', 'fallback', 'select', 'reference', 'slash', 'paste', 'companion'] as Scene[]).map(next => <button key={next} onClick={() => openScene(next)}>打开 {next}</button>)}
        {(['dark', 'light', 'minimal'] as const).map(theme => <button key={theme} onClick={() => { dispatch({ type: 'SET', payload: { themeMode: theme } }); setDrawer(false); }}>{theme}</button>)}
        <button onClick={() => { setPosition({ x: 12, y: 100 }); setDrawer(false); }}>移动浮层锚点</button>
      </nav>}
    </aside>
    {state.modalSettings && <ModalSettings />}{state.modalCtx && <ModalCtx />}
    {state.modalModels && <DialogReturnFocusProvider><ModalModels /></DialogReturnFocusProvider>}
    {scene === 'approval' && <ModalApproval pending={{ summary: LONG, detail: Array.from({ length: 60 }, (_, n) => `合成行 ${n} ${LONG}`).join('\n'), toolName: 'exec_command', highRisk: true }} onApprove={closeScene} onReject={closeScene} onApproveAll={closeScene} />}
    {scene === 'fallback' && <ModelDialogFallback failed />}
    {scene === 'select' && <div className="modal-mask"><div ref={selectDialogRef} className="modal modal-sm" role="dialog" aria-modal="true" aria-label="选择器验收">
      <div className="modal-head">真实 BoundedSelect</div><div className="modal-body">
        <label htmlFor="boundary-select">长列表标签</label><BoundedSelect id="boundary-select" ref={selectRef} defaultValue="v03" onChange={event => setSelected(event.target.value)}>
          {Array.from({ length: 30 }, (_, n) => <option key={n} value={`v${String(n).padStart(2, '0')}`} disabled={n === 4}>{n === 20 ? 'Zebra' : `Alpha${String(n).padStart(2, '0')}`} {LONG}</option>)}
        </BoundedSelect><button id="ref-focus" onClick={() => selectRef.current?.focus()}>使用 ref 聚焦</button>
        <BoundedSelect aria-label="整体禁用" disabled><option>禁用值</option></BoundedSelect><button id="after-select">后续焦点</button>
      </div><div className="modal-foot"><button onClick={closeScene}>关闭验收</button></div>
    </div></div>}
    {(scene === 'paste' || scene === 'companion') && <div className="modal-mask"><div className="modal" role="dialog" aria-modal="true" aria-label="附加选择器验收">
      <div className="modal-head">合成服务返回数据下的真实组件</div><div className="modal-body">
        {scene === 'paste' ? <PasteConfigPanel initialText={JSON.stringify({ apiKey: 'sk-fixture-only-not-a-real-key-1234567890', baseURL: 'https://fixture.invalid/v1', protocol: 'openai' })} onCancel={closeScene} />
          : <CodingCompanion sessionKey="fixture-boundary-companion" theme={state.themeMode} />}
      </div><div className="modal-foot"><button onClick={closeScene}>关闭附加验收</button></div>
    </div></div>}
    {(scene === 'reference' || scene === 'slash') && <div id="autocomplete-fixture">
      <textarea id="autocomplete-input" aria-label="合成引用输入锚点" autoFocus style={{ position: 'fixed', left: position.x, top: position.y, width: Math.min(240, innerWidth - 24), height: 32 }} defaultValue={scene === 'reference' ? '@fixture' : '/'} />
      {scene === 'reference' ? <ReferenceAutocomplete query="fixture" workspacePath="D:/fixture/project" position={position} onClose={closeScene} onSelect={item => { setSelected(item.relativePath); closeScene(); }} />
        : <CommandAutocomplete query="" commands={suppliedCommands} position={position} onClose={closeScene} onSelect={item => { setSelected(item.name); closeScene(); }} />}
    </div>}
    <CommandPalette /><Toast />
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><AppProvider><Fixture /></AppProvider></StrictMode>);
