// 例外：宿主事件与页面装配沿用单一入口；发送策略和各页面已拆分，本文件保留现有超过400行的装配代码。
import { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import { useAutoScroll } from '../components/useAutoScroll';
import { createRoot } from 'react-dom/client';
import { Search, ChevronDown, X, Pencil, ArrowUp, ArrowDown, CaseSensitive, WholeWord, Regex } from 'lucide-react';
import { AIMessage, AssistantConclusion } from '../components/MessageList';
import { assistantReplyInProcess } from '../lib/assistantPresentation';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { TurnProcess } from './TurnProcess';
import { TurnStatus } from '../components/TurnStatus';
import { turnActivity } from './turnActivity';
import { HistorySourceDetails } from './HistorySourceDetails';
import { IconSprite } from '../components/Icons';
import { AttachmentCard, type AttachmentPreview } from '../components/AttachmentCard';
import { readAttachmentBlob, validateAttachments } from '../api/attachments';
import { ActionButton } from '../components/ActionTooltip';
import { Composer } from './Composer';
import { TaskStatusBar } from './TaskStatusBar';
import { BrandEmptyState } from './BrandEmptyState';
import { Toolbar } from './Toolbar';
import { fileStatistics, type FileStatistics } from './taskStatistics';
import { applyEvents, post, receiveReply, request, type ExecutionEvent, type Snapshot, type Turn, type ProviderConfiguration } from './protocol';
import { Settings } from './Settings';
import './workbench.css';
import './narrow-layout.css';
import { ModelSelectionBarrier, selectedModel } from './modelSelection';
import { FilePreviewLayout } from '../components/FilePreviewLayout';
import { FILE_SNIPPET_REFERENCE_EVENT, appendFileSnippet, fileComposerBinding, type FileSnippetReference } from '../api/fileSnippetReference';
import { History as SessionHistory } from './History';
import { Changes } from './Changes';
import { ResultChanges } from './ResultChanges';
import { FunctionHelp } from '../components/FunctionHelp';
import { applyWorkbenchTheme } from './WorkbenchTheme';
import { PanelTabs } from './PanelTabs';
import { ConversationTabs } from './ConversationTabs';
import { MessageActions } from './MessageActions';
import { ResponseMetrics } from '../components/ResponseMetrics';
import { HistoryNavigation } from './HistoryNavigation';
import { messageAnchor, quoteMessage } from './messagePresentation';
import { MarkdownResources } from '../components/MarkdownResources';
import { loadIdeImage } from './imageResource';
import { ExecutionDetails } from './ExecutionDetails';
import { searchConversation, type SearchOptions } from './conversationSearch';
import { appendLocalFileReference, splitFileReferences, resolveLocalReferencePath } from '../api/localFileBrowser';
import { FileReferenceChips } from '../components/FileReferenceChips';
import { configureMessageResourceReader } from '../api/messageResources';
import { configureClipboardTransport } from '../api/messageClipboard';
import { mergeIdeContextUsage } from './contextPresentation';
import { acceptedIdeDraft, assertIdeSendIntent, captureIdeSendIntent, ideSendBinding, type IdeSendIntent } from './sendIntent';

function Workbench() {
  useEffect(() => {
    const resource = configureMessageResourceReader(async key => (await request<{value:string|null}>('inspect', {
      operation: 'workspace', payload: { action: 'messageResource', key },
    })).value);
    const clipboard = configureClipboardTransport({
      write: async (text, html) => { await request('messageClipboard', { operation: 'copy', text, html }); },
      read: async () => {
        const value = await request<{text:string;html:string;image?:string}>('messageClipboard', { operation: 'read' });
        const files = value.image ? [new File([Uint8Array.from(atob(value.image), character => character.charCodeAt(0))], '粘贴图片.png', { type: 'image/png' })] : [];
        return { text: value.text, html: value.html, files };
      },
    });
    return () => { resource(); clipboard(); };
  }, []);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [settings, setSettings] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState('外观');
  const [configuration, setConfiguration] = useState<ProviderConfiguration>();
  const [menu, setMenu] = useState('');
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [filter, setFilter] = useState('');
  const [searchOptions,setSearchOptions]=useState<SearchOptions>({matchCase:false,wholeWord:false,regex:false});
  const [searchIndex,setSearchIndex]=useState(0);
  const searchResult=useMemo(()=>searchConversation(turns,filter,searchOptions),[turns,filter,searchOptions]);
  const displayedTurns = useMemo(() => turns.filter(turn => menu !== 'search' || !filter || searchResult.ids.includes(turn.id)), [turns, menu, filter, searchResult]);
  const [notice, setNotice] = useState('');
  const [selecting, setSelecting] = useState(false);
  const selectionBarrier = useRef(new ModelSelectionBarrier());
  const confirmedSelection = useRef<{ providerId: string; model: string; routeRevision: string } | undefined>(undefined);
  const sendPending = useRef(false);
  const submittedIntent = useRef<IdeSendIntent | undefined>(undefined);
  const sendContextEpoch = useRef(0);
  const [sending, setSending] = useState(false);
  const [approval, setApproval] = useState<ExecutionEvent>();
  const [plan, setPlan] = useState<ExecutionEvent>();
  const [planNote, setPlanNote] = useState('');
  const [progress, setProgress] = useState<ExecutionEvent['plan']>();
  const [usage, setUsage] = useState<ExecutionEvent['usage']>();
  const [context, setContext] = useState<ExecutionEvent['context']>();
  const [files, setFiles] = useState<FileStatistics>();
  const [checkpoint, setCheckpoint] = useState<string>();
  const [before, setBefore] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ turn: Turn; text: string }>();
  const [branching, setBranching] = useState(false);
  const historyRevision = useRef('');
  const historyTotal = useRef(0);
  const syncRevision = useRef('');
  const scroll = useRef<HTMLDivElement>(null);
  const transcriptContent = useRef<HTMLDivElement>(null);
  const historyViewport = useRef<{ sessionId?: string; top: number; height: number } | undefined>(undefined);
  const followingRef = useRef(true);
  const { following, scrollToLatest, pauseFollowing } = useAutoScroll(scroll, transcriptContent, followingRef, `${settings}:${menu}:${snapshot?.sessionId ?? ''}`);
  const [cache, setCache] = useState<Record<string, AttachmentPreview>>({});
  const input = useRef<HTMLTextAreaElement>(null);
  const latestSession = useRef<string | undefined>(undefined);
  const draftRef = useRef('');
  const draftTouched = useRef(false);
  const configurationAttempt = useRef('');
  const configurationLoading = useRef<Promise<ProviderConfiguration> | null>(null);
  const latestSnapshot=useRef(snapshot);
  useEffect(()=>{latestSnapshot.current=snapshot;},[snapshot]);
  const [refreshingModels,setRefreshingModels]=useState(false);
  const modelRefreshRunning = useRef(false);

  useEffect(() => {
    function receive(event: Event) {
      const message = (event as CustomEvent).detail;
      if (!message || typeof message !== 'object') return;
      if (message.type === 'snapshot') {
        const previousSnapshot = latestSnapshot.current;
        if (previousSnapshot?.providerId !== message.providerId || previousSnapshot?.model !== message.model) {
          confirmedSelection.current = undefined;
        }
        if (ideSendBinding(previousSnapshot) !== ideSendBinding(message)) { sendContextEpoch.current++; }
        latestSnapshot.current = message;
        setSnapshot(message);
        // 草稿以输入事件同步给宿主，回执只在切换会话时恢复，避免流式快照覆盖正在输入的字符。
        if (latestSession.current !== message.sessionId) {
          setMenu('');
          setUsage(undefined); setContext(undefined); setFiles(undefined); setCheckpoint(undefined); setProgress(undefined);
          if (latestSession.current !== undefined || !draftTouched.current) {
            setDraft(message.draft ?? ''); draftRef.current = message.draft ?? '';
          }
          latestSession.current = message.sessionId;
        } else if (previousSnapshot && (previousSnapshot.providerId !== message.providerId
          || previousSnapshot.model !== message.model)) {
          setUsage(undefined); setContext(undefined);
        }
      }
      if (message.type === 'events') {
        const events = message.events as ExecutionEvent[];
        for (const item of events) {
          if (item.type === 'reply') {
            if (item.id) receiveReply(item as unknown as { id: string; data: unknown; error?: string });
            else if (item.error) setNotice(item.error);
          }
          if (item.type === 'approval') setApproval(item);
          if (item.kind === 'plan-review') { setPlan(item); setPlanNote(''); }
          if (item.kind === 'plan-progress') { setProgress(item.plan); if (item.plan?.status !== 'pending') setPlan(undefined); }
          if (item.type === 'usage') setUsage(item.usage);
          if (item.type === 'notice' && item.kind === 'context') setContext(previous => mergeIdeContextUsage(previous, item.context));
          if (item.type === 'notice' && item.kind === 'file-stats') setFiles(fileStatistics(item));
          if (item.type === 'result' && item.checkpointId) setCheckpoint(item.checkpointId);
          if (item.type === 'notice' && item.kind === 'info' && item.message) setNotice(item.message);
          if (item.type === 'history') { setBefore(item.data?.before ?? null);
            const keep = new Set((latestSnapshot.current?.attachments ?? []).map(attachment => attachment.path));
            setCache(previous => Object.keys(previous).some(key => !keep.has(key))
              ? Object.fromEntries(Object.entries(previous).filter(([key]) => keep.has(key))) : previous);
            if (item.prepend && scroll.current) historyViewport.current = { sessionId: latestSession.current, top: scroll.current.scrollTop, height: scroll.current.scrollHeight };
            historyRevision.current = item.data?.revision ?? ''; historyTotal.current = item.data?.totalMessages ?? 0;
            setContext(item.data?.context); }
          if (item.type === 'turn' || item.type === 'draftAccepted') {
            if (acceptedIdeDraft(submittedIntent.current, latestSnapshot.current,
              { text: draftRef.current, epoch: sendContextEpoch.current, acceptedText: item.text })) {
              setDraft(''); draftRef.current = ''; submittedIntent.current = undefined;
            }
            if (item.type === 'draftAccepted' || followingRef.current) scrollToLatest();
          }
          if (item.type === 'turn' || item.type === 'clear') {
            setFiles(undefined); setCheckpoint(undefined); setProgress(undefined); setUsage(undefined);
          }
          if (item.type === 'clear') { setContext(undefined); setApproval(undefined); setPlan(undefined); setBefore(null); }
          if (item.type === 'draftRestored') { setDraft(item.text ?? ''); draftRef.current = item.text ?? ''; }
          if (item.type === 'contextAdded') {
            changeDraft((item.paths ?? []).map(path => resolveLocalReferencePath(path, latestSnapshot.current?.workspace))
              .reduce(appendLocalFileReference, draftRef.current));
            setSettings(false); setMenu('');
            requestAnimationFrame(() => input.current?.focus());
          }
          if (item.type === 'finished') { setApproval(undefined); setPlan(undefined); post('refresh'); }
          if (item.type === 'replayOmitted') setNotice('较早记录保存在本地历史，可从历史会话查看。');
        }
        setTurns(previous => applyEvents(previous, events));
      }
    }
    window.addEventListener('codeghost', receive);
    post('ready');
    return () => window.removeEventListener('codeghost', receive);
  }, []);

  useLayoutEffect(() => {
    const anchor = historyViewport.current; historyViewport.current = undefined;
    if (anchor && anchor.sessionId === snapshot?.sessionId && scroll.current) {
      pauseFollowing(); scroll.current.scrollTop = anchor.top + scroll.current.scrollHeight - anchor.height;
    }
  }, [turns, snapshot?.sessionId, pauseFollowing]);

  useEffect(() => {
    if (!snapshot) return;
    applyWorkbenchTheme(snapshot, document.documentElement, document.getElementById('app')!, configuration?.appearance);
  }, [snapshot?.settings.theme, snapshot?.ideDark, snapshot?.settings.fontSize, snapshot?.settings.accent, snapshot?.themeColors, configuration?.appearance]);

  useEffect(() => {
    if (snapshot?.settings.executable && !snapshot.running && !snapshot.querying && !configuration
      && configurationAttempt.current !== snapshot.settings.executable) {
      configurationAttempt.current = snapshot.settings.executable; void perform(loadConfiguration);
    }
  }, [snapshot?.settings.executable, snapshot?.running, snapshot?.querying]);

  useEffect(() => {
    if (!snapshot?.supportsSync || !snapshot.settings.executable) return;
    let stopped = false, busy = false;
    const sync = async () => {
      if (busy || latestSnapshot.current?.running || latestSnapshot.current?.querying || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        const data = await request<{ configurationRevision: string; sessionRevision: string; deleted: boolean; running: boolean }>('inspect',
          { operation: 'sync', payload: { sessionId: snapshot.sessionId } });
        if (stopped) return;
        if (syncRevision.current !== data.configurationRevision) {
          await selectionBarrier.current.change(async () => {
            const latest = await inspect<ProviderConfiguration>('configuration');
            if (stopped || sendPending.current || latestSnapshot.current?.running) return;
            setConfiguration(latest);
            const chosen = selectedModel(latest, confirmedSelection.current);
            if (chosen) {
              await request('model', { providerId: chosen.providerId, model: chosen.model, routeRevision: chosen.routeRevision });
              confirmedSelection.current = chosen;
              setSnapshot(previous => previous ? { ...previous, ...chosen } : previous);
            }
          });
        }
        syncRevision.current = data.configurationRevision;
        if (data.deleted) post('detachSession', { sessionId: snapshot.sessionId });
        else if (!data.running && data.sessionRevision && data.sessionRevision !== historyRevision.current) {
          post('refresh', { sessionId: snapshot.sessionId });
        }
      } catch { /* 后台探针不清空记录；用户操作仍会显示具体读取失败。 */ }
      finally { busy = false; }
    };
    const timer = setInterval(() => void sync(), 5000);
    const focus = () => { void sync(); };
    window.addEventListener('focus', focus);
    return () => { stopped = true; clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [snapshot?.supportsSync, snapshot?.sessionId, snapshot?.workspace, snapshot?.settings.executable]);

  async function perform(action: () => Promise<unknown>) {
    setNotice('');
    try { await action(); } catch (error) { setNotice(error instanceof Error ? error.message : '操作未完成'); }
  }
  async function inspect<T>(operation: string): Promise<T> { return request<T>('inspect', { operation }); }
  async function loadConfiguration() {
    if (!configurationLoading.current) configurationLoading.current = inspect<ProviderConfiguration>('configuration')
      .then(value=>{setConfiguration(value);syncRevision.current=value.syncRevision??'';return value;}).finally(() => { configurationLoading.current = null; });
    return configurationLoading.current;
  }
  async function openSettings(initialTab = '外观') {
    setSettingsInitialTab(initialTab);
    setSettings(true);
    if (snapshot?.settings.executable) await perform(loadConfiguration);
  }
  async function refreshModels() {
    if(modelRefreshRunning.current)return;
    modelRefreshRunning.current=true;
    setRefreshingModels(true);
    try {await perform(async()=>{
      const current=await loadConfiguration();
      const provider=current.providers.find(item=>item.id===selection?.providerId&&item.enabled);
      if(!provider){setNotice('供应商与本地配置已刷新');return;}
      const result=await request<ProviderConfiguration>('inspect',{operation:'configuration',payload:{action:'refreshModels',revision:current.revision,providerId:provider.id}});
      setConfiguration(result);syncRevision.current=result.syncRevision??'';
      setNotice('供应商与模型目录已刷新，已保存的模型与当前选择保留');
    });}finally{modelRefreshRunning.current=false;setRefreshingModels(false);}
  }
  async function addFiles(files: File[]) {
    if ((snapshot?.attachments.length ?? 0) + files.length > 20) throw new Error('附件最多20个，原输入已保留');
    const attachments = await Promise.all(files.map(file => readAttachmentBlob(file, file.name)));
    validateAttachments(attachments);
    const result = await request<{ attachments: Array<AttachmentPreview & { path: string }> }>('pasteMessage', {
      attachments, sessionId: snapshot?.sessionId ?? '', conversationId: snapshot?.conversations?.find(item => item.selected)?.id,
    });
    setCache(previous => ({ ...previous, ...Object.fromEntries(result.attachments.map(item => [item.path, item])) }));
  }
  const english = snapshot?.settings.language === 'en';
  const chatVisible = !['history', 'changes', 'activity'].includes(menu);
  const text = (zh: string, en: string) => english ? en : zh;
  const selection = selectedModel(configuration, snapshot);
  const send = () => void perform(async () => {
    if (!draftRef.current.trim() || sendPending.current) return;
    sendPending.current = true;
    setSending(true);
    try {
      const intent = captureIdeSendIntent(draftRef.current, latestSnapshot.current, sendContextEpoch.current);
      const checkIntent = () => assertIdeSendIntent(intent, latestSnapshot.current, draftRef.current, sendContextEpoch.current);
      await selectionBarrier.current.settled();
      const outcome = await selectionBarrier.current.change(async () => {
        try {
          checkIntent();
          if (!latestSnapshot.current?.running) {
            const configured = await inspect<ProviderConfiguration>('configuration');
            checkIntent();
            setConfiguration(configured);
            const chosen = selectedModel(configured, confirmedSelection.current ?? latestSnapshot.current);
            if (!chosen) { throw new Error('所选模型已不可用，请重新选择；输入已保留。'); }
            await request('model', { providerId: chosen.providerId, model: chosen.model, routeRevision: chosen.routeRevision });
            checkIntent();
            confirmedSelection.current = chosen;
          }
          checkIntent(); submittedIntent.current = intent;
          try { await request('send', { text: intent.text, sessionId: intent.sessionId, workspace: intent.workspace }); }
          catch (cause) { submittedIntent.current = undefined; throw cause; }
          return { success: true as const };
        } catch (error) {
          // 本次输入失效或发送失败不污染选模屏障；显式选模失败仍由 settled 阻止发送。
          return { success: false as const, error };
        }
      });
      if (!outcome.success) { throw outcome.error; }
    } finally { sendPending.current = false; setSending(false); }
  });
  function changeModel(providerId: string, model: string) {
    setSelecting(true);
    void perform(() => selectionBarrier.current.change(async () => {
      const current = await inspect<ProviderConfiguration>('configuration');
      let configured = current;
      if (!latestSnapshot.current?.running) {
        configured = await request<ProviderConfiguration>('inspect', { operation: 'configuration', payload: {
          action: 'select', revision: current.revision, providerId, model,
        } });
      }
      setConfiguration(configured);
      const target = selectedModel(configured, { providerId, model });
      if (!target) throw new Error('模型目录已变化，请重新打开选择；输入已保留。');
      const chosen = await request<{ providerId: string; model: string; routeRevision: string }>('model', {
        providerId, model, routeRevision: target.routeRevision,
      });
      confirmedSelection.current = chosen;
      setContext(undefined); setUsage(undefined);
      setSnapshot(previous => previous ? { ...previous, ...chosen, reasoning: '' } : previous);
    })).finally(() => setSelecting(false));
  }
  function changeDraft(value: string) { draftTouched.current = true; setDraft(value); draftRef.current = value; post('draft', { text: value }); }
  useEffect(() => {
    const reference = (event: Event) => {
      const detail = (event as CustomEvent<FileSnippetReference>).detail;
      if (!detail || detail.binding !== fileComposerBinding(snapshot?.sessionId ?? '', snapshot?.workspace, 'ide')) return;
      changeDraft(appendFileSnippet(draftRef.current, detail)); detail.accepted = true;
      setSettings(false); setMenu(''); requestAnimationFrame(() => input.current?.focus());
    };
    window.addEventListener(FILE_SNIPPET_REFERENCE_EVENT, reference);
    return () => window.removeEventListener(FILE_SNIPPET_REFERENCE_EVENT, reference);
  }, [snapshot?.sessionId, snapshot?.workspace]);
  async function branch(turn: Turn, kind: 'edit' | 'retry' | 'reply', editedText?: string) {
    if (branching || snapshot?.running || !turn.sessionId || !turn.revision) return;
    setBranching(true);
    await perform(async () => {
      if ((snapshot?.panels?.length ?? 0) >= 8) throw new Error('最多打开8个标签页，请先关闭一个标签页');
      const next = turns.find(item => item.sourceIndex !== undefined && item.sourceIndex > (turn.replyIndex ?? -1));
      const index = kind === 'reply' ? next?.sourceIndex ?? historyTotal.current : turn.sourceIndex;
      if (index === undefined) throw new Error('请先刷新会话再操作');
      const result = await request<{ sessionId: string; draft?: string; draftPrefix?: string; reattachRequired?: boolean }>('inspect', { operation: 'workspace', payload: {
        action: 'sessionFork', sessionId: turn.sessionId, revision: turn.revision, index, prepare: kind !== 'reply',
      } });
      await request('openSession', { sessionId: result.sessionId, draft: editedText === undefined ? result.draft ?? '' : (result.draftPrefix ?? '') + editedText,
        retry: kind === 'retry' && !result.reattachRequired, reattachRequired: Boolean(result.reattachRequired) });
      setEditing(undefined);
    });
    setBranching(false);
  }
  function insert(kind: 'commands' | 'agents' | 'presets') {
    if (kind !== 'agents') { setMenu(value => value === kind ? '' : kind); return; }
    void perform(async () => {
      const data = await inspect<{ agents: typeof agents }>('agents'); setAgents(data.agents); setMenu('agents');
    });
  }
  const insertMenu = ['commands', 'presets', 'agents'].includes(menu) && <div className="ide-insert-menu">
    {(menu === 'agents' ? agents.map(agent => ({ label: agent.name, value: agent.id }))
      : menu === 'commands' ? ['review', 'test', 'fix', 'explain', 'compact'].map(value => ({ label: '/' + value, value: '/' + value + ' ' }))
      : ['分析当前项目结构，说明关键模块。', '修复这个问题并运行相关测试。', '审查改动，指出需要处理的问题。'].map(value => ({ label: value, value })))
      .map(item => <button key={item.value} onClick={() => {
        if (menu === 'agents') post('agent', { value: item.value, name: item.label }); else changeDraft(draftRef.current + item.value);
        setMenu(''); input.current?.focus();
      }}>{item.label}</button>)}
    {menu === 'agents' && !agents.length && <p className="muted">{text('尚未配置 Agent，可在设置中添加。', 'Add an Agent in settings to get started.')}</p>}
  </div>;

  return <MarkdownResources loadImage={loadIdeImage}><FilePreviewLayout><div data-chat-preview-root
    data-file-composer={fileComposerBinding(snapshot?.sessionId ?? '', snapshot?.workspace, 'ide')} className="ide-workbench" onClickCapture={event => {
    const anchor = (event.target as HTMLElement).closest('a');
    const target = anchor?.getAttribute('href');
    if (target?.startsWith('#ide-message-')) {
      event.preventDefault(); const original = document.getElementById(target.slice(1));
      if (!original) { setNotice('原消息不在当前页，请加载更早消息后定位。'); return; }
      pauseFollowing(); original.scrollIntoView({ behavior: 'smooth', block: 'center' });
      original.classList.remove('ide-quote-highlight'); void original.offsetWidth; original.classList.add('ide-quote-highlight');
      return;
    }
    if (anchor?.href && !anchor.getAttribute('href')?.startsWith('#')) { event.preventDefault(); post('link', { url: anchor.href }); }
  }}>
    <IconSprite />
    <FunctionHelp />
    {!snapshot?.nativeTabs && <PanelTabs panels={snapshot?.panels} onError={setNotice} />}
    {settings && snapshot ? <Settings initial={snapshot.settings} configuration={configuration}
      initialTab={settingsInitialTab}
      pluginVersion={snapshot.pluginVersion} runtime={snapshot.runtime}
      onPreviewSettings={patch => setSnapshot(current => current ? { ...current, settings: { ...current.settings, ...patch } } : current)}
      onConfiguration={setConfiguration} workspacePath={snapshot.workspace} supportsCodeIntelligence={snapshot.supportsCodeIntelligence} onClose={() => setSettings(false)} /> : <>
      <Toolbar snapshot={snapshot} english={english} onNew={() => { setMenu(''); post('newConversation'); }}
        onHistory={() => setMenu(value => value === 'history' ? '' : 'history')} onSplit={() => void perform(async () => { await request('newPanel'); })}
        onSearch={() => setMenu(value => value === 'search' ? '' : 'search')} onRefresh={() => post('refresh')}
        onSettings={() => void openSettings()} onChanges={() => setMenu(value => value === 'changes' ? '' : 'changes')} onError={setNotice} />
      <ConversationTabs snapshot={snapshot} onError={setNotice} />
      {menu === 'search' && <div className="ide-search"><Search size={14} /><input autoFocus aria-label="搜索" placeholder={text('搜索已加载消息', 'Search loaded messages')} value={filter} onChange={event => {setFilter(event.target.value);setSearchIndex(0);}} />
        {([[CaseSensitive,'matchCase','区分大小写'],[WholeWord,'wholeWord','全词匹配'],[Regex,'regex','正则表达式']] as const).map(([Icon,key,label])=><ActionButton key={key} aria-label={label} aria-pressed={searchOptions[key]} onClick={()=>{setSearchOptions({...searchOptions,[key]:!searchOptions[key]});setSearchIndex(0);}}><Icon size={14}/></ActionButton>)}
        <span className="muted" aria-live="polite">{searchResult.ids.length?searchIndex+1:0}/{searchResult.ids.length}</span>
        {([-1,1] as const).map(direction=><ActionButton key={direction} aria-label={direction===1?'下一处匹配':'上一处匹配'} disabled={!searchResult.ids.length} onClick={()=>{
          const matches=searchResult.ids;const next=(searchIndex+direction+matches.length)%matches.length;setSearchIndex(next);pauseFollowing();
          document.getElementById('ide-turn-'+matches[next])?.scrollIntoView({behavior:'smooth',block:'center'});
        }}>{direction===1?<ArrowDown size={13}/>:<ArrowUp size={13}/>}</ActionButton>)}
        <ActionButton aria-label="关闭搜索" onClick={() => setMenu('')}><X size={14} /></ActionButton>
      </div>}
      {menu==='search'&&searchResult.error&&<p className="ide-notice" role="alert">{searchResult.error}</p>}
      {menu === 'history' ? <SessionHistory currentSessionId={snapshot?.sessionId} onClose={() => setMenu('')} /> : menu === 'changes' ? <Changes initialRunId={checkpoint} onClose={() => setMenu('')} /> : menu === 'activity' ? <ExecutionDetails turns={turns} progress={progress} onClose={() => setMenu('')} /> :
        <div className="ide-chat-body"><HistoryNavigation key={snapshot?.sessionId ?? ''} turns={displayedTurns} running={Boolean(snapshot?.running)} before={before} loading={Boolean(snapshot?.querying)}
          scrollRef={scroll} contentRef={transcriptContent} followingRef={followingRef} onPause={pauseFollowing} onLatest={scrollToLatest}
          onEarlier={() => { pauseFollowing(); post('history', { sessionId: snapshot?.sessionId, before }); }} />
        <div className="ide-transcript" ref={scroll} tabIndex={0} aria-label="对话消息"><div ref={transcriptContent}>
          {turns.length >= 100 && <p className="muted">{text('当前展示最近 100 轮，可从历史查阅更早记录。', 'Showing the latest 100 turns. Open history for earlier records.')}</p>}
          {before !== null && <button className="load-earlier" disabled={turns.length >= 100 || snapshot?.querying} onClick={() => { pauseFollowing(); post('history', { sessionId: snapshot?.sessionId, before }); }}>{text('加载更早消息', 'Load earlier messages')}</button>}
          {!turns.length && <BrandEmptyState english={english} />}
          {displayedTurns.map(turn => <article className="ide-turn" data-ide-turn={turn.id} tabIndex={-1} id={'ide-turn-'+turn.id} key={turn.id}>
            <div id={messageAnchor(turn)} />
            {(turn.text || turn.attachments.length > 0) && <><div className="ide-user"><div className="ide-message-attachments">{turn.attachments.map((item, index) => <AttachmentCard key={index} attachment={item.path && cache[item.path] || item} />)}</div>
              {turn.references?.map((reference, index) => <button key={index} className="ide-message-reference" onClick={() => {
                const original = turns.find(item => item.messageId === reference.messageId || item.replyMessageId === reference.messageId);
                if (!original) { setNotice('原消息不在当前页，请从历史会话加载后定位。'); return; }
                pauseFollowing(); const element = document.getElementById('ide-turn-' + original.id);
                element?.scrollIntoView({ behavior: 'smooth', block: 'center' }); element?.classList.add('ide-quote-highlight');
              }}><small>{reference.role === 'assistant' ? 'CodeGhost' : '你'}</small><span>{reference.text}</span></button>)}
              <FileReferenceChips paths={splitFileReferences(turn.text).paths} /><ResponseMarkdown text={splitFileReferences(turn.text).text} fold /></div>
              <MessageActions turn={{ ...turn, attachments: turn.attachments.map(item => item.path && cache[item.path] || item) }} disabled={snapshot?.running || branching} onEdit={() => setEditing({ turn, text: turn.text })}
                onRetry={() => void branch(turn, 'retry')} onQuote={() => { changeDraft(quoteMessage(turn, false) + draftRef.current); input.current?.focus(); }}
                onError={setNotice} />
              {editing && messageAnchor(editing.turn) === messageAnchor(turn) && <div className="ide-message-editor"><textarea aria-label="重新编辑消息" value={editing.text} onChange={event => setEditing({ turn, text: event.target.value })} />
                <div className="compact-actions"><button onClick={() => setEditing(undefined)}>取消</button><button disabled={branching || !editing.text.trim()} onClick={() => void branch(turn, 'edit', editing.text)}>在新标签页继续</button></div></div>}
            </>}
            <div className="ide-assistant"><AIMessage live={Boolean(snapshot?.running && turn === turns.at(-1))}
              tail={<TurnStatus activity={turnActivity(turn, Boolean(snapshot?.running && turn === turns.at(-1)))}
                result={turn.reply ? { t: 'text', text: turn.reply, longDevelopment: turn.longDevelopment } : undefined} live={Boolean(snapshot?.running && turn === turns.at(-1))} />}>
              <HistorySourceDetails key={`${turn.identity ?? turn.id}:${turn.revision ?? ''}`} turn={turn} />
              <TurnProcess turn={turn} running={Boolean(snapshot?.running && turn === turns.at(-1))}
                detailActions={(turn.tools.some(tool => tool.name === 'exec_command') || turn === turns.at(-1) && (progress || files)) && <TaskStatusBar
                  turn={turn} progress={turn === turns.at(-1) ? progress : undefined} files={turn === turns.at(-1) ? files : undefined}
                  running={Boolean(snapshot?.running && turn === turns.at(-1))} english={english}
                  onActivity={() => setMenu('activity')} onReview={() => { setCheckpoint(turn.checkpointRunId); setMenu('changes'); }} />} />
              {!assistantReplyInProcess(Boolean(snapshot?.running && turn === turns.at(-1)), turn.phase) && <AssistantConclusion text={turn.reply} live={snapshot?.running && turn === turns.at(-1)} hideThinking>
              {turn.reply && <ResponseMetrics message={turn} />}
              {turn.checkpointRunId && snapshot?.workspace && (!snapshot.running || turn !== turns.at(-1)) && <ResultChanges workspacePath={turn.checkpointWorkspacePath || snapshot.workspace}
                sessionId={snapshot.sessionId}
                runId={turn.checkpointRunId} running={Boolean(snapshot.running)} />}
              {turn.reply && <MessageActions turn={turn} assistant live={Boolean(snapshot?.running && turn === turns.at(-1))} disabled={snapshot?.running || branching}
                onQuote={() => { changeDraft(quoteMessage(turn, true) + draftRef.current); input.current?.focus(); }} onBranch={() => void branch(turn, 'reply')} onError={setNotice} />}
              </AssistantConclusion>}
            </AIMessage></div></article>)}
        </div></div></div>}
      {chatVisible && !following && <button className="ide-latest" onClick={scrollToLatest}><ChevronDown size={14} />{text('回到最新', 'Latest')}</button>}
      {approval && <div className="ide-approval" role="group" aria-label="操作确认"><strong>{approval.summary}</strong><details><summary>{text('操作详情', 'Details')}</summary><pre>{approval.preview}</pre></details><div>
        {(['reject', 'approve', ...(approval.sessionEligible ? ['approve-session'] : [])] as const).map(value => <button key={value} onClick={() => { post('approval', { approvalId: approval.approvalId, value }); setApproval(undefined); }}>{value === 'reject' ? text('拒绝', 'Reject') : value === 'approve' ? text('允许一次', 'Allow once') : text('本会话允许', 'Allow for session')}</button>)}
      </div></div>}
      {plan && <section className="ide-approval" aria-label="计划确认"><strong>执行计划</strong><details open><summary>查看计划</summary><ResponseMarkdown text={plan.summary ?? ''} /><ol>{plan.steps?.map((step, index) => <li key={index}>{step}</li>)}</ol></details>
        <textarea aria-label="计划反馈" value={planNote} maxLength={4000} onChange={event => setPlanNote(event.target.value)} placeholder="需要调整时，写下你的意见" />
        <div><button onClick={() => { post('planDecision', { planId: plan.planId, decision: 'reject', note: planNote }); setPlan(undefined); }}>调整计划</button>
          <button className="primary" onClick={() => { post('planDecision', { planId: plan.planId, decision: 'approve', note: '' }); setPlan(undefined); }}>批准执行</button></div></section>}
      {chatVisible && progress && <details className="ide-queue"><summary>任务进度 {progress.steps.filter(step => step.s === 'done').length}/{progress.steps.length}</summary>
        {progress.steps.map((step, index) => <div key={index}><span>{step.s === 'done' ? '✓' : step.s === 'doing' ? '◌' : '·'} {step.text}</span></div>)}</details>}
      {chatVisible && !!snapshot?.queue.length && <details className="ide-queue"><summary>{snapshot.queue.length} {text('条待执行', 'queued')}</summary>{snapshot.queue.map((item, index) => <div key={index}><span>{item}</span><div className="compact-actions">
        <ActionButton aria-label={`上移任务 ${index + 1}`} disabled={index === 0} onClick={() => post('queueMove', { index, direction: -1 })}><ArrowUp size={12} /></ActionButton>
        <ActionButton aria-label={`下移任务 ${index + 1}`} disabled={index === snapshot.queue.length - 1} onClick={() => post('queueMove', { index, direction: 1 })}><ArrowDown size={12} /></ActionButton>
        <ActionButton aria-label={`编辑任务 ${index + 1}`} onClick={() => post('queueEdit', { index })}><Pencil size={12} /></ActionButton>
        <ActionButton aria-label={`立即执行任务 ${index + 1}`} onClick={() => post('queueSendNow', { index })}>立即</ActionButton>
        {snapshot.running && <ActionButton aria-label={`追加要求 ${index + 1}`} onClick={() => post('queueSteer', { index })}>追加</ActionButton>}
        <ActionButton aria-label={`删除队列 ${index + 1}`} onClick={() => post('queueRemove', { index })}><X size={12} /></ActionButton></div></div>)}<button onClick={() => post('queueStart')}>{text('继续队列', 'Continue queue')}</button></details>}
      {notice && <p className="ide-notice" role="status">{notice}<ActionButton aria-label="关闭提示" onClick={() => setNotice('')}><X size={12} /></ActionButton></p>}
      {chatVisible && <Composer snapshot={snapshot} draft={draft} cache={cache} english={english} input={input}
        configuration={configuration} selection={selection} selecting={selecting} sending={sending} context={context} usage={usage}
        contextRuntime={{ active: Boolean(snapshot?.running), startedAt: turns.at(-1)?.startedAt, streamText: turns.at(-1)?.reply }}
        insertMenu={insertMenu} onDraft={changeDraft} onFiles={addFiles} onSend={send}
        onStop={() => post('stop')} onRemoveAttachment={index => post('removeAttachment', { index })}
        onRemoveReference={index => post('removeReference', { index })} onReference={() => post('reference')}
        onInsert={insert} onMode={value => post('permission', { value })}
        onModel={changeModel} onReasoning={value => post('reasoning', { value })}
        onInteractionMode={value => void perform(() => request('interactionMode', { value }))}
        onConfigure={() => void openSettings('模型')} onError={setNotice} onRefreshModels={refreshModels} refreshingModels={refreshingModels} />}
      <footer className="ide-footer"><span>{snapshot?.querying ? text('正在读取本地数据…', 'Reading local data…') : snapshot?.running ? text('正在执行…', 'Running…') : snapshot?.runtime ? text('已连接本地工作台', 'Local workbench connected') : text('正在连接本地工作台…', 'Connecting…')}</span></footer>
    </>}
  </div></FilePreviewLayout></MarkdownResources>;
}

createRoot(document.getElementById('app')!).render(<Workbench />);
