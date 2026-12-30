import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ActivityEntry, RunActivity } from '../api/agentActivity';
import { Tooltip } from './Tooltip';
import './development-activity.css';
import { formatDuration } from '../lib/displayUnits';
import { ProcessTerminal } from './ProcessTerminal';
import { resolveLiveProcess, liveProcessState, subscribeLiveProcesses, liveProcessRevision } from '../api/processes';
import { checkTaskPreview } from '../api/taskCompletion';
import { normalizePreviewUrl } from '../api/previewServer';
import { getLoginBrowser } from '../api/browserPreference';
import { useToast } from '../store/store';
import { I } from './Icons';
import { batchSummary, categoryIcon, categoryLabel, groupToolEntries, toolCategory, type ToolBatch } from '../lib/toolBatches';
import { useExecutionDisclosure } from './useExecutionDisclosure';
import { ReasoningDetails } from './ReasoningMarkdown';
import { ParallelAgentGrid } from './ParallelAgentGrid';
import { AssistantContent } from './AssistantContent';
import { splitThinkingContent, thinkingDisplayText } from '../lib/thinkingContent';
import { DevelopmentProcessFrame, DevelopmentProcessRow } from './DevelopmentProcessFrame';
import { runProgressLabel } from '../api/runProgress';
import { copyText } from '../api/copyText';

function TerminalEntry({ handle, workspace }: { handle: string; workspace: string }) {
  const [open, setOpen] = useState(false);
  try { resolveLiveProcess(handle, workspace); } catch { return <p>历史进程仅保留记录，不恢复控制。</p>; }
  return <><Tooltip label={open ? '收起终端' : '打开终端'} description="查看本次应用运行的真实输出并手动输入；不会启动新进程，收起不会停止进程。"><button type="button" className="process-terminal-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? '收起终端' : '打开终端'}</button></Tooltip>{open && <ProcessTerminal key={handle} handle={handle} workspace={workspace} />}</>;
}

function PreviewEntry({ url, handle, workspace }: { url: string; handle?: string; workspace: string }) {
  const toast = useToast();
  useSyncExternalStore(subscribeLiveProcesses, liveProcessRevision, liveProcessRevision);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const generation = useRef(0);
  const normalized = normalizePreviewUrl(url);
  const localUrl = normalized && !new URL(normalized).username && !new URL(normalized).password ? normalized : undefined;
  const state = handle ? liveProcessState(handle, workspace) : undefined;
  const reason = !localUrl ? '此记录没有可用的本机预览地址。'
    : state === 'exited' ? '网页预览已停止。可回到最新成果卡准备运行网页，原地址仅保留为记录。'
    : state !== 'running' ? '此地址仅保留为记录，无法确认原预览仍在运行。请在最新成果卡查看或准备运行网页。' : '';
  useLayoutEffect(() => {
    generation.current++;
    pending.current = false;
    setBusy(false);
    setNotice('');
    return () => { generation.current++; };
  }, [url, handle, workspace, state]);
  const act = async (action: 'open' | 'copy') => {
    if (reason || pending.current || !handle || !localUrl) return;
    const token = generation.current;
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const status = await checkTaskPreview({ handle, workspace });
      if (token !== generation.current) return;
      if (status !== 'running' || liveProcessState(handle, workspace) !== 'running') {
        setNotice(status === 'exited' || liveProcessState(handle, workspace) === 'exited'
          ? '网页预览已停止。可回到最新成果卡准备运行网页。'
          : '暂时无法确认网页预览是否仍在运行。请先在运行终端核对，再重试。');
        return;
      }
      if (action === 'open') await invoke('open_local_preview_url', { browser: getLoginBrowser(), url: localUrl });
      else {
        if (!navigator.clipboard) { setNotice('剪贴板不可用，未复制预览地址。'); return; }
        await navigator.clipboard.writeText(localUrl);
        if (token === generation.current) toast('预览地址已复制');
      }
    } catch {
      if (token === generation.current) setNotice(action === 'open'
        ? '未能打开浏览器。可点击“复制地址”，重新确认预览仍在运行后手动打开。'
        : '剪贴板不可用，未复制预览地址。');
    } finally {
      if (token === generation.current) { pending.current = false; setBusy(false); }
    }
  };
  return <div className="activity-preview">
    {localUrl && <code className="activity-preview-url" title={localUrl}>{localUrl}</code>}
    <Tooltip label="打开预览" description={reason || '先确认原预览进程仍在运行，再在外部浏览器打开本机地址；不会启动新进程。'}>
      <button type="button" className="process-terminal-toggle" disabled={busy || Boolean(reason)} onClick={() => void act('open')}>{busy ? '确认中…' : '打开预览'}</button>
    </Tooltip>
    <Tooltip label="复制预览地址" description={reason || '先确认原预览进程仍在运行，再复制本机地址。'}>
      <button type="button" className="process-terminal-toggle" disabled={busy || Boolean(reason)} onClick={() => void act('copy')}>复制地址</button>
    </Tooltip>
    {(reason || notice) && <p role="status">{reason || notice}</p>}
  </div>;
}

const STATUS_TEXT: Record<ActivityEntry['status'], string> = { pending: '排队中', running: '进行中', completed: '已结束', failed: '失败', blocked: '未执行', interrupted: '已中断' };

export function activityDuration(start: number, end: number): string {
  return formatDuration(end - start);
}

function isExceptionalEntry(entry: ActivityEntry): boolean {
  return ['failed', 'blocked', 'interrupted'].includes(entry.status);
}

/** 单行细条：图标位 + 动作 + 目标 + 右侧状态点，行内不再嵌套卡片。 */
function ActivityStrip({ entry, workspace, currentTime, disclosureKey }: { entry: ActivityEntry; workspace: string; currentTime: number; disclosureKey?: string }) {
  const [open, setOpen] = useExecutionDisclosure(false, `${entry.id}:${entry.status}`, disclosureKey && `${disclosureKey}:entry:${entry.id}`);
  const [copyStatus, setCopyStatus] = useState('');
  const command = entry.tool === 'exec_command';
  const process = ['start_process', 'process_status', 'process_write_stdin', 'stop_process', 'resize_process'].includes(entry.tool || '');
  const processState = useSyncExternalStore(subscribeLiveProcesses,
    () => entry.processHandle ? liveProcessState(entry.processHandle, workspace) : undefined,
    () => undefined);
  const statusText = entry.status === 'completed' && entry.tool === 'start_process'
    ? processState === 'running' ? '进程运行中' : processState === 'exited' ? '进程已退出' : '启动调用已返回'
    : STATUS_TEXT[entry.status];
  const source = command ? '命令行' : process ? '进程工具' : entry.tool === 'write_file' ? '写入文件' : entry.tool === 'replace_text' ? '修改文件' : entry.tool === 'delete_file' ? '删除文件' : entry.kind === 'tool' ? '工具调用' : entry.kind === 'subagent' ? '子任务' : entry.kind === 'hook' ? '执行钩子' : '任务状态';
  const noDuration = entry.timingKnown === false || entry.status === 'pending' || entry.status === 'blocked' || entry.kind === 'hook'
    || (entry.status === 'interrupted' && entry.finishedAt === undefined);
  const detail = entry.exitCode !== undefined || entry.summary
    ? `${entry.exitCode !== undefined ? `退出码 ${entry.exitCode}${entry.summary ? ' · ' : ''}` : ''}${entry.summary || ''}`
    : '';
  const target = entry.file || (command ? entry.commandEvidence?.command.replace(/\s+/g, ' ') : '');
  const label = command ? '运行命令' : entry.tool === 'replace_text' ? '修改文件' : entry.tool === 'read_skill' ? '读取技能' : entry.label;
  const executionLabel = command
    ? (entry.commandEvidence?.sandboxed === true ? '本机执行 · 受限沙箱'
      : entry.commandEvidence?.sandboxed === false ? '本机执行 · 当前账号权限' : '本次执行权限未记录')
    : '本机执行 · 托管进程不经沙箱';
  return <DevelopmentProcessRow open={open} onOpenChange={setOpen} command={command} label={label}
    summaryTitle={source + ' · ' + entry.label} metadata={{'data-status':entry.status,'data-warning':command && entry.status === 'failed' || undefined,
      'data-kind':entry.kind,'data-phase':entry.phase,'data-tool':entry.tool,'data-category':toolCategory(entry)}}
    icon={entry.kind === 'tool' && <span className="activity-category-mark" aria-label={categoryLabel(toolCategory(entry))}><I name={categoryIcon(toolCategory(entry))} size={13} /></span>}
    target={target && <Tooltip label={command ? '完整命令' : '完整路径'} description={target} placement="top"><code className={`development-strip-file${command ? ' is-command' : ' is-file'}`} tabIndex={0}>{target}</code></Tooltip>}
    tail={<><time className="development-entry-time">{noDuration ? '—' : activityDuration(entry.startedAt, entry.finishedAt ?? currentTime)}</time>
      <span className="development-entry-status">{entry.status === 'completed' && entry.kind === 'phase' ? '已记录' : entry.kind === 'subagent' && entry.status === 'completed' ? '已回收' : statusText}</span>
      <span className="development-marker development-status-dot" aria-hidden="true" /></>}>
    {detail && <p className="development-strip-detail" data-code-heuristic={entry.summary?.includes('需核对') || undefined}>{detail}</p>}
    {entry.tool === 'start_process' && entry.status === 'completed' && <p>这里只记录启动调用完成，不代表服务就绪或业务验证通过。运行状态以本次托管进程为准，可从顶栏“后台”查看日志、检测服务与停止进程。</p>}
    {entry.file && <div className="activity-file-path">{entry.file}</div>}
    {entry.tool && <div className="activity-tool-id"><span>{source}</span><code>{entry.tool}</code>{(command || process) && <span>{entry.status === 'blocked' ? '未执行' : executionLabel}</span>}</div>}
    {(entry.commandEvidence || entry.file || entry.summary) && <div className="activity-tool-id"><button type="button" onClick={() => {
      const text = entry.commandEvidence ? [entry.commandEvidence.command, entry.commandEvidence.stdout, entry.commandEvidence.stderr,
        entry.commandEvidence.truncated ? '（以上为保留的有界摘录，不是完整执行日志）' : undefined].filter(value => value !== undefined).join('\n\n')
        : [entry.file, entry.summary].filter(Boolean).join('\n');
      void copyText(text).then(() => setCopyStatus('已复制保留内容'), () => setCopyStatus('未复制，请选择内容后复制'));
    }}>复制保留内容</button><span role="status">{copyStatus}</span></div>}
    {command && <>
      {entry.commandEvidence ? <>
        <div className="command-cwd">工作目录 <code>{entry.commandEvidence.cwd}</code></div>
        <pre aria-label="执行命令"><code>{entry.commandEvidence.command}</code></pre>
        {entry.commandEvidence.stdout !== undefined && <><span className="command-output-label">标准输出</span><pre aria-label="标准输出">{entry.commandEvidence.stdout || '（空）'}</pre></>}
        {entry.commandEvidence.stderr !== undefined && <><span className="command-output-label">标准错误</span><pre aria-label="标准错误">{entry.commandEvidence.stderr || '（空）'}</pre></>}
        {entry.commandEvidence.stdout === undefined && entry.commandEvidence.stderr === undefined && <p>{entry.status === 'running' ? '等待命令返回输出' : '本条记录未保存命令输出'}</p>}
        {entry.commandEvidence.truncated && <p>记录已截断，仅展示部分命令或输出。</p>}
      </> : <p>此记录未保存命令和输出详情。</p>}
    </>}
    {entry.processHandle && <TerminalEntry key={entry.processHandle} handle={entry.processHandle} workspace={workspace} />}
    {entry.previewUrl && <PreviewEntry url={entry.previewUrl} handle={entry.processHandle} workspace={workspace} />}

  </DevelopmentProcessRow>;
}

/** 连续同类操作的批次组：组头给聚合结论，组内仍是单行细条。 */
function ActivityBatch({ batch, workspace, currentTime, disclosureKey }: { batch: ToolBatch; workspace: string; currentTime: number; disclosureKey?: string }) {
  const [expanded, setOpen] = useExecutionDisclosure(batch.defaultOpen, `${batch.key}:${batch.running > 0}`, disclosureKey && `${disclosureKey}:batch:${batch.key}`);
  const summary = batchSummary(batch);
  const title = `批量${categoryLabel(batch.category)} (${batch.entries.length})`;
  return <li className="development-batch" data-open={expanded} data-has-failure={batch.failed > 0 || batch.blocked > 0} data-category={batch.category}>
    <Tooltip label={expanded ? `收起${title}` : `展开${title}`} description="执行时展开，结束后收起；失败和未执行的数量始终保留，点击查看详细记录。" placement="top">
      <button type="button" className="development-batch-head" aria-expanded={expanded} onClick={() => setOpen(!expanded)}>
        <span className="activity-category-mark" aria-hidden="true"><I name={categoryIcon(batch.category)} size={13} /></span>
        <span className="development-batch-title">{title}</span>
        {summary && <span className={`development-batch-summary${batch.failed > 0 || batch.blocked > 0 ? ' is-failure' : ''}`}>{summary}</span>}
      </button>
    </Tooltip>
    {expanded && <ol className="development-batch-list">
      {batch.entries.map(entry => <ActivityStrip key={entry.id} entry={entry} workspace={workspace} currentTime={currentTime} disclosureKey={disclosureKey} />)}
    </ol>}
  </li>;
}

export const DevelopmentActivity = memo(function DevelopmentActivity({ activity, embedded = false, thinking = '', thinkingLive = false, children, tailOwned = false, disclosureKey }: {
  activity: RunActivity; embedded?: boolean; thinking?: string; thinkingLive?: boolean; children?: import('react').ReactNode;
  tailOwned?: boolean; disclosureKey?: string;
}) {
  const displayThinking = thinkingDisplayText(thinking, thinkingLive);
  const [open, setExpanded] = useExecutionDisclosure(!activity.ended, `${activity.runId}:${activity.ended}`, disclosureKey);
  const [limit, setLimit] = useState(6);
  const [now, setNow] = useState(Date.now);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  const failedTools = Math.max(activity.failedTools, activity.entries.filter(entry => entry.status === 'failed').length);
  const blockedTools = Math.max(activity.blockedTools, activity.entries.filter(entry => entry.status === 'blocked').length);
  const interruptedEntry = activity.entries.some(entry => entry.status === 'interrupted');
  const interrupted = activity.interrupted === true || activity.phase === 'stopped';
  const hasExecutionFailure = failedTools > 0 || blockedTools > 0 || interruptedEntry;
  const failedEntries = activity.entries.filter(entry => entry.status === 'failed');
  const failuresRecovered = activity.phase === 'done' && failedEntries.length === failedTools && failedEntries.every(entry => {
    if (entry.commandEvidence?.recovered === true) return true;
    const position = activity.entries.indexOf(entry);
    return activity.entries.slice(position + 1).some(next => next.status === 'completed' && next.tool === entry.tool && (entry.commandEvidence
      ? next.commandEvidence?.command === entry.commandEvidence.command && next.commandEvidence.cwd === entry.commandEvidence.cwd
      : Boolean(entry.file) && next.file === entry.file));
  });
  const needsAttention = activity.phase === 'attention' || activity.phase === 'error' || activity.phase === 'waiting';
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  useEffect(() => {
    if (activity.ended || !visible) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activity.ended, visible]);
  const operationEntries = activity.entries.filter(entry => (entry.kind !== 'phase' || Boolean(entry.tool))
    && (entry.kind !== 'commentary' || entry.thinking || splitThinkingContent(entry.summary || '').segments.length > 0));
  // 较早的失败始终留在过程内，不随最近记录分页一起隐藏。
  const rows = operationEntries.filter((entry, index) => entry.kind !== 'subagent'
    && (index >= operationEntries.length - limit || entry.status === 'running' || entry.status === 'pending' || isExceptionalEntry(entry)));
  const hiddenEntries = operationEntries.filter(entry => entry.kind !== 'subagent').length - rows.length;
  const subAgents = activity.entries.filter(entry => entry.kind === 'subagent');
  const currentTime = Math.max(now, activity.updatedAt);
  const elapsed = activityDuration(activity.startedAt, activity.finishedAt ?? (activity.ended ? activity.updatedAt : currentTime));
  const streamingThought = !activity.ended && activity.phase === 'thinking' && thinkingLive;
  const summaryShowsProgress = streamingThought && displayThinking
    && !operationEntries.some(entry => entry.status === 'running');
  const liveStatus = !tailOwned && !activity.ended && !summaryShowsProgress ? runProgressLabel(activity) : undefined;

  // 纯正文回复已有生成提示，无工具和思考时无需再占一块执行记录。
  if (!operationEntries.length && !displayThinking && !hasExecutionFailure && !interrupted && !children && ['responding', 'done'].includes(activity.phase)) return null;

  return <><DevelopmentProcessFrame open={open} onOpenChange={setExpanded} ended={activity.ended} phase={activity.phase}
    embedded={embedded} quiet={!activity.ended && !operationEntries.length && !displayThinking && !needsAttention} visible={visible}
    statistics={<>{(activity.completedTools ?? 0) > 0 && <span className="development-tool-count">{activity.completedTools} 次操作</span>}
          {(activity.phase === 'attention' || activity.phase === 'waiting') && <span className="development-warning">待确认</span>}
          {activity.phase === 'error' && <span className="development-failure">本轮失败</span>}
          {failedTools > 0 && activity.phase !== 'error' && <span className={failuresRecovered ? 'development-history-failures' : 'development-failure'}>{failuresRecovered ? '历史失败 ' : ''}{failedTools} 次{failuresRecovered ? '' : '失败'}</span>}
          {blockedTools > 0 && <span className="development-warning">{blockedTools} 次未执行</span>}
          {(interrupted || interruptedEntry) && <span className="development-warning">{interrupted ? '本轮已中断' : '操作已中断'}{interruptedEntry ? ` · ${activity.entries.filter(entry => entry.status === 'interrupted').length} 项未确认完成` : ''}</span>}
</>}
    elapsed={activity.timingKnown === false ? undefined : (activity.interrupted ? '已记录 ' : '') + elapsed}
    status={liveStatus}>
    <ParallelAgentGrid entries={subAgents} now={currentTime} />
      {hiddenEntries > 0 && <Tooltip label="查看更多过程记录" description="逐批展开本轮较早的操作记录。" placement="top"><button className="development-more" type="button" onClick={() => setLimit(value => value + 40)}>显示更早的 {Math.min(40, hiddenEntries)} 条记录</button></Tooltip>}
      {activity.omittedEntries > 0 && <p className="development-note">较早的 {activity.omittedEntries} 条记录已精简，本轮总数保留。</p>}
      {rows.length > 0 && <ol className="development-timeline">
        {groupToolEntries(rows).map(group => group.kind === 'batch'
          ? <ActivityBatch key={group.key} batch={group} workspace={activity.workspacePath} currentTime={currentTime} disclosureKey={disclosureKey} />
          : group.entry.kind === 'commentary'
            ? <li key={group.key} className="development-commentary" aria-label="模型进展"><I name="i-chat" size={13} /><div className="development-commentary-content">
                {group.entry.thinking && <ReasoningDetails text={group.entry.thinking}
                  lifecycle={activity.phase === 'waiting' ? `waiting:${activity.entries.at(-1)?.id}` : undefined}
                  disclosureKey={disclosureKey && `${disclosureKey}:thinking:${group.entry.id}`} />}
                {group.entry.summary && <AssistantContent text={group.entry.summary} />}
              </div></li>
            : <ActivityStrip key={group.key} entry={group.entry} workspace={activity.workspacePath} currentTime={currentTime} disclosureKey={disclosureKey} />)}
      </ol>}
      {children}
      {displayThinking && <ReasoningDetails text={displayThinking} lifecycle={activity.ended ? 'ended' : activity.phase} live={streamingThought} disclosureKey={disclosureKey && `${disclosureKey}:thinking`} />}
  </DevelopmentProcessFrame>
  </>;
});
