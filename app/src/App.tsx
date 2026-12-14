import { isConversationSidebarAvailable, isFirstConversation } from './api/firstConversation';
import { resolveAppearance, resolveThemeMode } from './api/appearance';
import './components/appearance-settings.css';
import './styles/workspace-six.css';
import './styles/desktop.css';
import './styles/desktop-panels.css';
import type { SummaryTarget } from './components/ConversationSummary';
import { useSystemAppearance } from './components/useSystemAppearance';
// ══════════════════════════════════════════════════
// CodeGhost · 根组件
// ══════════════════════════════════════════════════
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { appUpdate } from './api/appUpdate';
import { ScheduledTaskRuntime } from './components/ScheduledTaskRuntime';
import { AppProvider, useAppDispatch, useAppState, useAppSelector } from './store/store';
import { IconSprite } from './components/Icons';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DialogReturnFocusProvider } from './components/DialogReturnFocus';
import { TopBar } from './components/TopBar';
import { WorkbenchLayout } from './components/WorkbenchLayout';
import { Sidebar } from './components/Sidebar';
import { AccountStatusBar } from './components/AccountStatusBar';
import { Chat } from './components/Chat';
import { RightPanel } from './components/RightPanel';
import { CodingCompanion } from './components/CodingCompanion';
import { WorkbenchRuntime } from './components/WorkbenchRuntime';
import { SettingsDialog } from './components/SettingsDialog';
import { Toast } from './components/Toast';
import { PersistenceStatus } from './components/PersistenceStatus';
import { ExecutionLogNotice } from './components/ExecutionLogSettings';
import { ModelTraceNotice } from './components/ModelTraceSettings';
import { CommandPalette as CommandPaletteComponent } from './components/CommandPalette';
import { getAgentSettings } from './api/agentSettings';
import { connectMcpServer, listMcpServers } from './api/mcp';
import { PanelResizer, usePanelWidth } from './components/PanelResizer';
import { fitPanelWidths, panelLimits } from './lib/panelWidth';

const AutomationDashboard = lazy(() => import('./components/AutomationDashboard').then(module => ({ default: module.AutomationDashboard })));
const LocalToolMaker = lazy(() => import('./components/LocalToolMaker').then(module => ({ default: module.LocalToolMaker })));
const LocalToolLibrary = lazy(() => import('./components/LocalToolLibrary').then(module => ({ default: module.LocalToolLibrary })));
const LocalToolMaintenance = lazy(() => import('./components/LocalToolMaintenance').then(module => ({ default: module.LocalToolMaintenance })));
const LocalToolTransfer = lazy(() => import('./components/LocalToolTransfer').then(module => ({ default: module.LocalToolTransfer })));
const StableChat = memo(Chat);
const StableSidebar = memo(Sidebar);
const StableTopBar = memo(TopBar);
const StableRightPanel = memo(RightPanel);
const CommandPalette = memo(CommandPaletteComponent);
const StableSettingsDialog = memo(SettingsDialog);
const StableIcons = memo(IconSprite);
const StableExecutionLogNotice = memo(ExecutionLogNotice);

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <WorkspaceSkipLink />
        <Shell />
      </AppProvider>
    </ErrorBoundary>
  );
}


function WorkspaceSkipLink() {
  const automation = useAppSelector(state => state.sideTab === 'tasks');
  return <a className="skip-link" href={automation ? '#automation-title' : '#chatInput'}>{automation ? '跳到自动化工作台' : '跳到任务输入框'}</a>;
}

export function Shell() {
  const installing = useSyncExternalStore(appUpdate.subscribe, () => appUpdate.getSnapshot().status === 'installing');
  const [toolMakerOpen, setToolMakerOpen] = useState(false);
  const [toolPinId, setToolPinId] = useState<string>();
  const [toolLibraryOpen, setToolLibraryOpen] = useState(false);
  const [toolMaintenanceId, setToolMaintenanceId] = useState<string>();
  const [toolTransfer, setToolTransfer] = useState<{ registrationId?: string }>();
  useEffect(() => {
    const open = () => { setToolTransfer(undefined); setToolMaintenanceId(undefined); setToolLibraryOpen(false); setToolMakerOpen(true); };
    const openLibrary = (event: Event) => {
      const id = (event as CustomEvent).detail?.pinnedId;
      setToolPinId(typeof id === 'string' ? id : undefined);
      setToolTransfer(undefined); setToolMaintenanceId(undefined); setToolMakerOpen(false); setToolLibraryOpen(true); };
    const openMaintenance = (event: Event) => {
      const id: unknown = (event as CustomEvent<{ registrationId?: unknown }>).detail?.registrationId;
      if (typeof id !== 'string' || !/^[a-fA-F0-9]{64}$/.test(id)) return;
      setToolTransfer(undefined); setToolMakerOpen(false); setToolPinId(undefined); setToolLibraryOpen(false); setToolMaintenanceId(id);
    };
    const openTransfer = (event: Event) => {
      const id: unknown = (event as CustomEvent<{ registrationId?: unknown }>).detail?.registrationId;
      if (id !== undefined && (typeof id !== 'string' || !/^[a-fA-F0-9]{64}$/.test(id))) return;
      setToolMakerOpen(false); setToolPinId(undefined); setToolLibraryOpen(false); setToolMaintenanceId(undefined); setToolTransfer({ registrationId: id as string | undefined });
    };
    window.addEventListener('codeghost:local-tool-maker', open);
    window.addEventListener('codeghost:local-tool-library', openLibrary);
    window.addEventListener('codeghost:local-tool-maintenance', openMaintenance);
    window.addEventListener('codeghost:local-tool-transfer', openTransfer);
    return () => {
      window.removeEventListener('codeghost:local-tool-maker', open);
      window.removeEventListener('codeghost:local-tool-library', openLibrary);
      window.removeEventListener('codeghost:local-tool-maintenance', openMaintenance);
      window.removeEventListener('codeghost:local-tool-transfer', openTransfer);
    };
  }, []);
  const state = useAppState(['accentColor', 'modalCtx', 'modalModels', 'modalSettings', 'mode', 'reviewCollapsed',
    'sessionId', 'sideTab', 'sidebarCollapsed', 'themeColor', 'themeMode', 'textSize', 'appearance', 'workspacePath']);
  const dispatch = useAppDispatch();
  const firstConversation = useAppSelector(isFirstConversation);
  const conversationSidebarAvailable = useAppSelector(isConversationSidebarAvailable);
  const automationActive = state.sideTab === 'tasks';
  const sidebarAvailable = conversationSidebarAvailable || automationActive;
  const companionProjectPath = useAppSelector(current => {
    const session = current.sessions[current.mode].find(item => item.id === current.sessionId);
    return session?.workspaceKind === 'project' ? session.workspacePath ?? '' : '';
  });
  const sidebarVisible = sidebarAvailable && !state.sidebarCollapsed;
  const reviewVisible = !automationActive && !firstConversation && !state.reviewCollapsed;
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 900px)');
    const collapsePanels = () => {
      if (narrow.matches) dispatch({ type: 'SET', payload: { sidebarCollapsed: true, reviewCollapsed: true } });
    };
    collapsePanels();
    narrow.addEventListener('change', collapsePanels);
    return () => narrow.removeEventListener('change', collapsePanels);
  }, [dispatch]);
  const left = usePanelWidth('left');
  const right = usePanelWidth('right');
  const projectDraftRef = useRef<(path: string) => void>(null);
  const summaryTargetRef = useRef<SummaryTarget>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(() => ({ width: window.innerWidth }));
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const refresh = () => {
      const width = body.clientWidth;
      setLayout(previous => previous.width === width ? previous : { width });
    };
    const resize = new ResizeObserver(refresh);
    resize.observe(body);
    refresh();
    return () => resize.disconnect();
  }, [firstConversation, automationActive]);
  const workspaceMinimum = 480;
  const panelAreaWidth = layout.width;
  const layoutSidebarVisible = sidebarVisible;
  const panels = fitPanelWidths(panelAreaWidth, layoutSidebarVisible ? left.width : 0, reviewVisible ? right.width : 0, workspaceMinimum);
  const leftLimits = panelLimits('left', panelAreaWidth, panels.right, workspaceMinimum);
  const rightLimits = panelLimits('right', panelAreaWidth, panels.left, workspaceMinimum);
  const openLogSettings = useCallback(() => {
    dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'diagnostics' } });
  }, [dispatch]);
  const mcpConnecting = useRef(new Set<string>());

  useEffect(() => {
    if (!state.workspacePath) return;
    let cancelled = false;
    const connectConfiguredServers = async () => {
      const active = new Set((await listMcpServers().catch(() => [])).map(server => server.server_id));
      const configured = getAgentSettings().mcpServers.filter(server => server.enabled && server.autoConnect && server.endpoint.trim());
      for (const server of configured) {
        if (cancelled || active.has(server.id) || mcpConnecting.current.has(server.id)) continue;
        mcpConnecting.current.add(server.id);
        try {
          await connectMcpServer(server, state.workspacePath);
          active.add(server.id);
        } catch {
          // 保持断开；设置页会显示手动重试入口，不在后台循环拉起失败进程。
        } finally {
          mcpConnecting.current.delete(server.id);
        }
      }
    };
    void connectConfiguredServers();
    const handleSettings = () => { void connectConfiguredServers(); };
    window.addEventListener('codeghost:agent-settings', handleSettings);
    return () => { cancelled = true; window.removeEventListener('codeghost:agent-settings', handleSettings); };
  }, [state.workspacePath]);

  // 把实时宽度写进 CSS 变量，让 .sidebar / .review 内部与外层包裹盒共用同一份尺寸，
  // 避免「外层 320、内层 380」这类错位。
  const systemDark = useSystemAppearance();
  const appearance = useMemo(() => resolveAppearance(state, systemDark), [state.themeMode, state.accentColor, state.textSize, state.appearance, systemDark]);
  const shellStyle = {
    ...appearance,
    '--sidebar-w': `${panels.left || left.width}px`,
    '--review-w': `${panels.right || right.width}px`,
  } as CSSProperties & { '--canvas'?: string; '--accent'?: string; '--sidebar-w'?: string; '--review-w'?: string };

  return (
    <div id="app" data-theme={resolveThemeMode(state.themeMode, systemDark)} data-reduced-motion={state.appearance.reducedMotion}
      data-acrylic={state.appearance.acrylic} style={shellStyle} inert={installing}>
      <StableIcons />
      <ScheduledTaskRuntime />
      <WorkbenchRuntime />
      <StableTopBar />
      <PersistenceStatus />
      <StableExecutionLogNotice onOpenSettings={openLogSettings} />
      <ModelTraceNotice onOpenSettings={openLogSettings} />
      <WorkbenchLayout ref={bodyRef}>
        {sidebarAvailable && <div className="sidebar-column" id="sidebar-panel" hidden={!sidebarVisible}><StableSidebar projectDraftRef={projectDraftRef} /></div>}
        {sidebarVisible && <PanelResizer side="left" width={panels.left} limits={leftLimits} onWidth={left.setWidth} onCommit={left.commitWidth} />}
        {automationActive && <ErrorBoundary><Suspense fallback={<main className="min-w-0 flex-1 bg-canvas p-8 text-muted" role="status">正在打开自动化工作台…</main>}><AutomationDashboard /></Suspense></ErrorBoundary>}
        {/* 保持聊天挂载，避免页面切换丢失草稿、打断执行或重建工具审查状态。 */}
        <div id="conversation-workspace" hidden={automationActive} inert={automationActive} className={automationActive ? 'hidden' : 'flex min-h-0 min-w-0 flex-1'}>
        <div className="cg-conversation-primary"><StableChat projectDraftRef={projectDraftRef} summaryTargetRef={summaryTargetRef} /></div>
        {reviewVisible && <>
          <PanelResizer side="right" width={panels.right} limits={rightLimits} onWidth={right.setWidth} onCommit={right.commitWidth} />
        </>}
        {!firstConversation && <div className={state.reviewCollapsed ? 'companion-host' : 'review-column'} id="review-panel">
          <StableRightPanel summaryTargetRef={summaryTargetRef} active={reviewVisible} />
        </div>}
        </div>
      </WorkbenchLayout>
      <AccountStatusBar compact={!sidebarVisible} />
      <div hidden={automationActive || state.modalSettings}>
        <CodingCompanion sessionKey={`${state.mode}:${state.sessionId}`} theme={state.themeMode} projectPath={companionProjectPath}
          onSettings={() => dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'companion' } })} />
      </div>

      {/* 弹窗 */}
      {state.modalSettings && <StableSettingsDialog kind="settings" />}
      {state.modalCtx && <StableSettingsDialog kind="context" />}
      <CommandPalette />
      {toolMakerOpen && <DialogReturnFocusProvider><ErrorBoundary><Suspense fallback={null}>
        <LocalToolMaker onClose={() => setToolMakerOpen(false)} />
      </Suspense></ErrorBoundary></DialogReturnFocusProvider>}
      {toolLibraryOpen && <DialogReturnFocusProvider><ErrorBoundary><Suspense fallback={null}>
        <LocalToolLibrary pinnedId={toolPinId} onClose={() => { setToolPinId(undefined); setToolLibraryOpen(false); }} />
      </Suspense></ErrorBoundary></DialogReturnFocusProvider>}
      {toolMaintenanceId && <DialogReturnFocusProvider><ErrorBoundary><Suspense fallback={null}>
        <LocalToolMaintenance registrationId={toolMaintenanceId} onClose={() => { setToolMaintenanceId(undefined); setToolLibraryOpen(true); }} />
      </Suspense></ErrorBoundary></DialogReturnFocusProvider>}
      {toolTransfer && <DialogReturnFocusProvider><ErrorBoundary><Suspense fallback={null}>
        <LocalToolTransfer registrationId={toolTransfer.registrationId} onClose={() => { setToolTransfer(undefined); setToolLibraryOpen(true); }} />
      </Suspense></ErrorBoundary></DialogReturnFocusProvider>}
      <Toast />
    </div>
  );
}
