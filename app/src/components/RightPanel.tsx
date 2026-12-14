import { useAppDispatch } from '../store/store';
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelHandle, type ImperativePanelGroupHandle } from 'react-resizable-panels';
import { BrowserPanel } from './BrowserPanel';
import { LocalFileBrowser } from './LocalFileBrowser';
import { ConversationSummary, type SummaryTargetRef } from './ConversationSummary';
import { ListTree, FolderOpen, Globe, FileCode2, PanelLeftOpen, GitCompare } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import './right-panel.css';

const Review = lazy(() => import('./Review').then(module => ({ default: module.Review })));
const panelTabs = [['files', '工作区文件', FolderOpen], ['review', '变更审查', GitCompare], ['summary', '对话摘要', ListTree], ['browser', '网页预览', Globe]] as const;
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
  const [opened, setOpened] = useState<Set<Tab>>(() => new Set(['files']));
  const select = (value: Tab) => { setTab(value); setOpened(previous => new Set([...previous, value])); };
  useEffect(() => {
    const review = () => {
      setOpened(previous => new Set([...previous, 'review' as const]));
      setTab('review');
    };
    window.addEventListener('codeghost:open-review', review);
    return () => window.removeEventListener('codeghost:open-review', review);
  }, []);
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
    {opened.has('files') && <div id="right-files-view" className="right-review-view" role="tabpanel"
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
    </div>}
    {opened.has('review') && <div id="right-review-view" className="right-review-view" role="tabpanel"
      aria-labelledby="right-review-tab" hidden={tab !== 'review'}>
      <Suspense fallback={<span role="status">正在加载变更审查…</span>}>
        <Review active={active && tab === 'review'} />
      </Suspense>
    </div>}
    <div id="right-summary-view" role="tabpanel" aria-labelledby="right-summary-tab" hidden={tab !== 'summary'}>
      {active && summaryTargetRef && tab === 'summary' && <ConversationSummary targetRef={summaryTargetRef} />}
    </div>
    {opened.has('browser') && <div id="right-browser-view" className="right-browser-view" role="tabpanel" aria-labelledby="right-browser-tab" hidden={tab !== 'browser'}>
      <BrowserPanel active={active && tab === 'browser'} />
    </div>}
  </div>;
}
