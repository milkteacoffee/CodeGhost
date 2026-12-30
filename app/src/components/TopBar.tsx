import { Activity } from 'lucide-react';
import * as Popover from '@radix-ui/react-popover';
// ══════════════════════════════════════════════════
// 顶栏：品牌、全局入口与系统状态
// ══════════════════════════════════════════════════
import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '../api/keyring';
import { isConversationSidebarAvailable, isFirstConversation } from '../api/firstConversation';
import { useAppDispatch, useAppState, useAppSelector, useToast } from '../store/store';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { WindowControls } from './WindowControls';
import { UpdateNotice } from './UpdateNotice';
import { BackgroundManager } from './BackgroundManager';
import { ProjectTools } from './ProjectTools';
import './topbar-controls.css';
import { checkForCodeGhostUpdate, getAutoUpdateCheck } from '../api/clientConfig';
import { useShortcutSettings } from '../api/shortcutSettings';
import {
  formatResourceBytes,
  formatResourcePercent,
  getSavedAgentMemoryLimitMiB,
  getSystemResources,
  RESOURCE_SETTINGS_CHANGED,
  setAgentMemoryLimit,
  type ResourceSnapshot,
} from '../api/systemResources';

function toggleMaximize(event: ReactMouseEvent<HTMLElement>) {
  if (!isTauri()) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('button, a, input, select, textarea, [role="menuitem"]')) return;
  getCurrentWindow().toggleMaximize().catch(() => undefined);
}

export function TopBar() {
  return <WorkbenchTopBar />;
}

function WorkbenchTopBar() {
  const firstConversation = useAppSelector(isFirstConversation);
  const sidebarAvailable = useAppSelector(isConversationSidebarAvailable);
  const dispatch = useAppDispatch();
  const state = useAppState(['sidebarCollapsed', 'reviewCollapsed', 'sideTab']);
  const toast = useToast();
  const shortcuts = useShortcutSettings();
  useEffect(() => {
    if (isTauri()) void setAgentMemoryLimit(getSavedAgentMemoryLimitMiB()).catch(() => undefined);
  }, []);
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [resources, setResources] = useState<ResourceSnapshot | null>(null);
  const [resourceError, setResourceError] = useState('');
  useEffect(() => {
    if (!getAutoUpdateCheck()) return;
    checkForCodeGhostUpdate().then(result => {
      if (result.updateAvailable) toast(`CodeGhost ${result.config.release.version} 已发布，可在“设置 → 关于”中直接下载更新`);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let refreshing = false;
    const refreshResources = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const snapshot = await getSystemResources();
        if (!disposed) {
          setResources(snapshot);
          setResourceError('');
        }
      } catch {
        if (!disposed) setResourceError('系统资源采样暂不可用');
      } finally {
        refreshing = false;
      }
    };

    if (resourcesOpen) void refreshResources();
    const timer = resourcesOpen ? window.setInterval(() => void refreshResources(), 2000) : undefined;
    const handleSettingsChanged = (event: Event) => {
      const snapshot = (event as CustomEvent<ResourceSnapshot>).detail;
      if (snapshot) setResources(snapshot);
    };
    window.addEventListener(RESOURCE_SETTINGS_CHANGED, handleSettingsChanged);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener(RESOURCE_SETTINGS_CHANGED, handleSettingsChanged);
    };
  }, [resourcesOpen]);

  return (
    // 整条顶栏就是窗口标题栏（已关闭系统装饰），因此标为拖拽区：
    // 空白处可拖动窗口、双击可最大化，按钮单独取消拖拽以免吃掉点击。
    <header className="topbar" data-tauri-drag-region onDoubleClick={toggleMaximize}>
      <div className="topbar-start" data-tauri-drag-region>
      <Tooltip label="命令面板" description="搜索并执行全局操作。" shortcut={shortcuts.palette || 'Ctrl+Shift+P'} placement="bottom">
        <button type="button" className="icon-btn" aria-label="打开命令面板" aria-haspopup="dialog" onClick={() => window.dispatchEvent(new Event('codeghost:command-palette'))}>
          <I name="i-search" size={18} />
        </button>
      </Tooltip>
      {!sidebarAvailable && state.sideTab !== 'tasks' && <Tooltip label="自动化" description="打开定时任务工作台。" placement="bottom">
        <button type="button" className="btn ghost topbar-automation" aria-label="自动化" onClick={() => dispatch({ type: 'SET', payload: { sideTab: 'tasks', sidebarCollapsed: false } })}>
          <I name="i-clock" size={18} />自动化
        </button>
      </Tooltip>}
      {(sidebarAvailable || state.sideTab === 'tasks') && <Tooltip label={state.sidebarCollapsed ? '展开会话侧栏' : '收起会话侧栏'} description="查看会话、归档和自动化。" placement="bottom">
        <button type="button" className="icon-btn" aria-label={state.sidebarCollapsed ? '展开会话侧栏' : '收起会话侧栏'} aria-expanded={!state.sidebarCollapsed} aria-controls="sidebar-panel" onClick={() => dispatch({ type: 'TOGGLE_SIDEBAR', payload: { side: 'left', exclusive: window.innerWidth <= 900 } })}>
          <I name="i-panel-left" size={18} />
        </button>
      </Tooltip>}
      {!firstConversation && state.sideTab !== 'tasks' && <ProjectTools />}
      <BackgroundManager />
      <div id="compact-account-slot" />
      </div>
      <div className="topbar-center">
        <Tooltip label="CodeGhost" description="AI 原生开发工作台：在一个会话里理解代码、执行任务并审查结果。" placement="bottom">
          <div className="brand">
            <I name="i-logo" size={18} />
            <span className="brand-name">CodeGhost</span>
          </div>
        </Tooltip>
      </div>
      <div className="topbar-end" data-tauri-drag-region>
      <UpdateNotice />
      <Popover.Root open={resourcesOpen} onOpenChange={setResourcesOpen}>
        <Tooltip label="系统资源" placement="bottom" suppressed={resourcesOpen}><Popover.Trigger asChild>
          <button type="button" className="icon-btn" aria-label="系统资源"><Activity size={18} aria-hidden="true" /></button>
        </Popover.Trigger></Tooltip>
        <Popover.Content className="resource-strip desktop-resources" side="bottom" align="end" sideOffset={6} collisionPadding={12} aria-label="系统资源">
          <Tooltip label="CPU 使用率" description="来自 Windows GetSystemTimes 的系统 CPU 实时采样。" placement="bottom">
            <span className="resource-stat"><I name="i-cpu" size={13} /><b>CPU</b><strong>{formatResourcePercent(resources?.cpuPercent ?? null)}</strong></span>
          </Tooltip>
          <Tooltip label="GPU 使用率" description="来自 Windows GPU Engine 性能计数器；驱动不提供计数器时显示不可用。" placement="bottom">
            <span className="resource-stat"><I name="i-gpu" size={13} /><b>GPU</b><strong>{formatResourcePercent(resources?.gpuPercent ?? null)}</strong></span>
          </Tooltip>
          <Tooltip label="应用内存与已分配上限" description={`应用已用 ${formatResourceBytes(resources?.processMemoryBytes ?? null)}；用户分配上限 ${formatResourceBytes(resources?.agentMemoryLimitBytes ?? null)}。物理内存总量 ${formatResourceBytes(resources?.systemMemoryTotalBytes ?? null)}。应用工作集与子进程限额口径不同，分配上限不代表预占内存。`} placement="bottom">
            <span className="resource-stat resource-memory"><I name="i-mem" size={13} /><b>内存</b><strong>{resources?.processMemoryBytes == null ? '--' : `${Math.round(resources.processMemoryBytes / 1048576)}MB`}/{resources?.agentMemoryLimitBytes == null ? '--' : `${Number((resources.agentMemoryLimitBytes / 1073741824).toFixed(1))}GB`}</strong></span>
          </Tooltip>
          {resourceError && <span className="resource-error" title={resourceError}>资源不可用</span>}
        </Popover.Content>
      </Popover.Root>
      {!firstConversation && state.sideTab !== 'tasks' && <Tooltip label={state.reviewCollapsed ? '展开工作面板' : '收起工作面板'} description="查看工作区文件、对话摘要或网页预览。" placement="bottom">
        <button type="button" className="icon-btn" aria-label={state.reviewCollapsed ? '展开工作面板' : '收起工作面板'} aria-expanded={!state.reviewCollapsed} aria-controls="review-panel" onClick={() => dispatch({ type: 'TOGGLE_SIDEBAR', payload: { side: 'right', exclusive: window.innerWidth <= 900 } })}>
          <I name="i-panel-right" size={18} />
        </button>
      </Tooltip>}
      {/* 窗口控制排在整条顶栏的末尾，右侧栏切换紧贴其左，方便一手够到两个面板开关。 */}
      <WindowControls />
      </div>
    </header>
  );
}
