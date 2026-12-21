import { useAppDispatch } from '../store/store';
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelHandle, type ImperativePanelGroupHandle } from 'react-resizable-panels';
import { LocalFileBrowser } from './LocalFileBrowser';
import type { SummaryTargetRef } from './ConversationSummary';
import { ListTree, FolderOpen, Globe, FileCode2, PanelLeftOpen } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import { ErrorBoundary } from './ErrorBoundary';
import './right-panel.css';

const BrowserPanel = lazy(() => import('./BrowserPanel').then(module => ({ default: module.BrowserPanel })));
const ConversationSummary = lazy(() => import('./ConversationSummary').then(module => ({ default: module.ConversationSummary })));

const panelTabs = [['files', '工作区文件', FolderOpen], ['summary', '对话摘要', ListTree], ['browser', '网页预览', Globe]] as const;
type Tab = typeof panelTabs[number][0];
export function RightPanel({ active, summaryTargetRef }: { active: boolean; summaryTargetRef?: SummaryTargetRef }) {
  const tabs = summaryTargetRef ? panelTabs : panelTabs.filter(([id]) => id !== 'summary');
  const dispatch = useAppDispatch();
  const [tab, setTab] = useState<Tab>('files');
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const tree = useRef<ImperativePanelHandle>(null);
  const split = useRef<ImperativePanelGroupHandle>(null);
  useEffect(() => { const opened = () => { setTab('files'); dispatch({ type: 'SET', payload: { reviewCollapsed: false } }); };
    window.addEventListener('codeghost:file-preview-opened', opened);
    return () => window.removeEventListener('codeghost:file-preview-opened', opened);
  }, [dispatch]);
  // 网页首次打开后保持挂载，切换标签时保留浏览会话。
  const [browserOpened, setBrowserOpened] = useState(false);
  const select = (value: Tab) => {
    setTab(value);
    if (value === 'browser') setBrowserOpened(true);
  };
  const selectTab = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { return; }
    event.preventDefault();
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (tabs.findIndex(item => item[0] === tab) + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    select(tabs[index][0]); document.getElementById('right-'+tabs[index][0]+'-tab')?.focus();
  };
  return <div className="right-panel" hidden={!active}>
    <div className="right-panel-tabs" role="tablist" aria-label="右侧工作面板">
      {tabs.map(([id,label,Icon]) => <button key={id} id={'right-'+id+'-tab'} type="button" role="tab" aria-label={label} title={label} aria-selected={tab === id} aria-controls={'right-'+id+'-view'} tabIndex={tab === id ? 0 : -1} onKeyDown={selectTab} onClick={() => select(id)}><Icon size={14} /><span>{label}</span></button>)}
    </div>
    <div id="right-files-view" className="right-review-view" role="tabpanel"
      aria-labelledby="right-files-tab" hidden={tab !== 'files'} data-tree-collapsed={treeCollapsed}>
      {treeCollapsed && <div className="workspace-tree-rail"><ActionButton aria-label="展开工作区文件树"
        onClick={() => tree.current?.expand()}><PanelLeftOpen size={16} /></ActionButton></div>}
        <PanelGroup ref={split} direction="horizontal" className="workspace-file-split">
        <Panel ref={tree} id="workspace-file-tree" order={1} defaultSize={30} minSize={15} maxSize={65} collapsible collapsedSize={0}
          onCollapse={() => setTreeCollapsed(true)} onExpand={() => setTreeCollapsed(false)}>
          <div className="workspace-file-tree" hidden={treeCollapsed}>
            <LocalFileBrowser onCollapse={() => tree.current?.collapse()} />
          </div>
        </Panel>
        <PanelResizeHandle className="workspace-file-handle" aria-label="调整文件树与代码宽度，双击恢复默认比例"
          onDoubleClick={() => split.current?.setLayout([30, 70])} />
        <Panel id="workspace-file-code" order={2} defaultSize={70} minSize={35}>
      <div className="cg-file-preview-dock" data-file-preview-dock>
        <div className="workspace-preview-empty"><FileCode2 size={30} strokeWidth={1} />
          <p>从左侧选择文件开始预览</p></div>
      </div>
        </Panel>
      </PanelGroup>
    </div>
    <div id="right-summary-view" role="tabpanel" aria-labelledby="right-summary-tab" hidden={tab !== 'summary'}>
      {active && summaryTargetRef && tab === 'summary' && <ErrorBoundary>
        <Suspense fallback={<p className="p-4 text-sm text-muted" role="status">正在加载对话摘要…</p>}>
          <ConversationSummary targetRef={summaryTargetRef} />
        </Suspense>
      </ErrorBoundary>}
    </div>
    {browserOpened && <div id="right-browser-view" className="right-browser-view" role="tabpanel" aria-labelledby="right-browser-tab" hidden={tab !== 'browser'}>
      <ErrorBoundary>
        <Suspense fallback={<p className="p-4 text-sm text-muted" role="status">正在加载网页预览…</p>}>
          <BrowserPanel active={active && tab === 'browser'} />
        </Suspense>
      </ErrorBoundary>
    </div>}
  </div>;
}
