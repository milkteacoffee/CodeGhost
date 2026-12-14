import { useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { VerificationEvidence } from '../components/VerificationEvidence';
import { taskFollowupReason, taskFollowupPrompt, taskPreview, taskVerification, taskNeedsDelivery, type TaskFollowupKind } from '../api/taskCompletion';
import { startProcess, liveProcessHandle, stopProcess, readLiveProcess, liveProcessRevision, subscribeLiveProcesses } from '../api/processes';
import { ProcessTerminal } from '../components/ProcessTerminal';
import { collectTaskArtifacts, type TaskArtifact } from '../api/artifacts';
import { createActivityStore, type RunActivity } from '../api/agentActivity';
import { restoreActivity } from '../api/activityPersistence';
import { taskInterruption, type TaskInterruption } from '../api/taskOutcome';
import type { Message, VerificationRecord } from '../data/types';
import '../design.css';

const counters = { requests: 0, nativeCalls: 0, prepared: 0, reads: 0, statuses: 0, stops: 0, opens: 0, copies: 0, runtimeChecks: 0, unexpected: 0 };
const pageSources: Record<string, string> = { TSX: 'src/App.tsx', JSX: 'src/App.jsx', Vue: 'src/App.vue', Svelte: 'src/App.svelte' };
const copiedUrls: string[] = [];
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
  writeText: async (url: string) => { counters.copies++; copiedUrls.push(url); },
} });
const processSnapshot = { id: 'fixture-preview', pid: 121, running: true, exit_code: null as number | null,
  stdout: 'Ready at http://127.0.0.1:5173/\n', stderr: '', pty: false, rows: null, cols: null };
let fixtureProcessHandle: string | undefined;
let readFailure = false;
let wrongPid = false;
let runtimeStatus: 'found' | 'notFound' | 'unknown' = 'found';
let runtimeDelay = 0;
const html = '<h1>合成待办网页</h1><button onclick="document.title=\'不应执行\'">添加事项</button><script>fetch("https://fixture.invalid/")</script>';
Object.assign(window, {
  __verificationFollowupCounters: counters,
  __activityPreviewCopies: copiedUrls,
  fetch: async () => { counters.requests++; throw new Error('Fixture forbids network requests'); },
  __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown>) => {
    counters.nativeCalls++;
    if (command === 'persistent_kv_set') return;
    if (command === 'detect_script_runtime' && args.runtime === 'node') {
      counters.runtimeChecks++;
      if (runtimeDelay) await new Promise(resolve => setTimeout(resolve, runtimeDelay));
      return { runtime: 'node', status: runtimeStatus, command: runtimeStatus === 'found' ? 'node' : null };
    }
    if (command === 'start_process') return { ...processSnapshot };
    if (command === 'process_status') {
      counters.statuses++;
      if (readFailure) throw new Error('Fixture status unavailable');
      return { ...processSnapshot, pid: wrongPid ? processSnapshot.pid + 1 : processSnapshot.pid };
    }
    if (command === 'stop_process') {
      counters.stops++;
      processSnapshot.running = false; processSnapshot.exit_code = 0;
      return { ...processSnapshot };
    }
    if (command === 'open_local_preview_url') { counters.opens++; return; }
    if (command === 'read_file' && ['index.html', 'sort.mjs', ...Object.values(pageSources)].includes(String(args.path)) && args.workspacePath === 'D:/fixture') {
      counters.reads++;
      const pageSource = Object.values(pageSources).includes(String(args.path));
      return { success: true, data: args.path === 'index.html' ? html : pageSource
        ? 'export default function App() { return <button>合成页面按钮</button>; }'
        : 'export const sort = values => [...values].sort((a, b) => a - b);' };
    }
    counters.unexpected++;
    throw new Error('Fixture forbids other native calls');
  } },
});
const { TaskArtifacts } = await import('../components/TaskArtifacts');
const { DevelopmentActivity } = await import('../components/DevelopmentActivity');

export function Fixture() {
  useSyncExternalStore(subscribeLiveProcesses, liveProcessRevision, liveProcessRevision);
  const [trackedProcess, setTrackedProcess] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [historicalPreview, setHistoricalPreview] = useState(false);
  const [processError, setProcessError] = useState('');
  const [readMode, setReadMode] = useState('正常');
  const [status, setStatus] = useState<VerificationRecord['status']>('failed');
  const [missingRecord, setMissingRecord] = useState(false);
  const [missingDelivery, setMissingDelivery] = useState(false);
  const [deliveryRequired, setDeliveryRequired] = useState(true);
  const [web, setWeb] = useState(false);
  const [script, setScript] = useState(false);
  const [pageSource, setPageSource] = useState<string>();
  const [hasUrl, setHasUrl] = useState(false);
  const [, setRuntimeRevision] = useState(0);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [otherWorkspace, setOtherWorkspace] = useState(false);
  const [interruption, setInterruption] = useState<TaskInterruption>();
  const [checkOnly, setCheckOnly] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [batchStatus, setBatchStatus] = useState<'committed' | 'rolled_back' | 'recovery_required'>();
  const [commandStatus, setCommandStatus] = useState<'success' | 'failed' | 'removed' | 'partial' | 'omitted'>();
  const commandStore = createActivityStore(() => 1000);
  const commandRun = commandStore.begin('fixture:command', 'D:/fixture');
  const commandTool = { name: 'exec_command', arguments: { cmd: 'node', args: ['fixture-generate.mjs'] } };
  commandRun.toolStarted(commandTool);
  commandRun.toolFinished(commandTool, { success: commandStatus !== 'failed', result: { exit_code: commandStatus === 'failed' ? 1 : 0,
    workspace_changes: { complete: commandStatus !== 'partial', total: commandStatus === 'omitted' ? 7 : 1,
      paths: ['index.html'], entries: [{ path: 'index.html', kind: commandStatus === 'removed' ? 'removed' : 'file' }] } } });
  commandRun.finish('attention', '合成命令操作');
  const commandActivity = restoreActivity(JSON.parse(JSON.stringify(commandStore.get('fixture:command'))));
  const commandArtifacts = collectTaskArtifacts({ activity: commandActivity });
  const effectiveInterruption = commandStatus === 'failed' ? 'command-failed' as const : interruption;
  const batchStore = createActivityStore(() => 1000);
  const batchRun = batchStore.begin('fixture:batch', 'D:/fixture');
  const batchTool = { name: 'batch_replace', arguments: {} };
  batchRun.toolStarted(batchTool);
  batchRun.toolFinished(batchTool, { success: batchStatus === 'committed', result: { status: batchStatus, changed: ['index.html', 'sort.mjs'],
    reverted: batchStatus === 'rolled_back' ? ['index.html', 'sort.mjs'] : [], conflicts: batchStatus === 'recovery_required' ? ['index.html'] : [] } });
  batchRun.finish('attention', '合成批量操作');
  const batchActivity = restoreActivity(JSON.parse(JSON.stringify(batchStore.get('fixture:batch'))));
  const batchArtifacts = collectTaskArtifacts({ activity: batchActivity });
  const oldFile: TaskArtifact = { id: 'html', kind: 'change', path: 'index.html', title: 'index.html', status: 'ok', preview: 'html', detail: '写入' };
  const oldDelivery = { required: true, changedPaths: ['index.html'] };
  const oldMessage: Message = { t: 'text', runId: 'fixture:old', taskWorkspacePath: 'D:/fixture', delivery: oldDelivery, artifacts: [oldFile] };
  const carried = collectTaskArtifacts({ delivery: missingDelivery ? { required: true, changedPaths: [] } : oldDelivery,
    activity: deleted ? { workspacePath: 'D:/fixture', entries: [{ id: 1, kind: 'tool', tool: 'delete_file', file: 'index.html', label: '删除', phase: 'coding', status: 'completed', startedAt: 1 }] } as Message['activity'] : undefined,
    continuation: { state: { version: 1, sessionId: 'fixture', taskId: 'fixture:task', workspace: 'D:/fixture', edits: [], commands: [], delivery: oldDelivery },
      sessionId: 'fixture', workspacePath: 'D:/fixture', messages: [oldMessage] },
  });
  const pageArtifacts = pageSource ? collectTaskArtifacts({ activity: { ...commandActivity!, entries: ['vite.config.js', pageSource].map((file, id) => ({
    id, kind: 'tool', tool: 'write_file', file, label: '写入', phase: 'coding', status: 'completed', startedAt: 1,
  })) } }) : undefined;
  const message: Message = { t: 'text', runId: 'fixture:1', taskWorkspacePath: 'D:/fixture',
    artifacts: pageSource && !missingDelivery ? pageArtifacts : commandStatus ? commandArtifacts : batchStatus ? batchArtifacts : checkOnly ? carried : script && !missingDelivery
      ? [{ id: 'script', kind: 'change', path: 'sort.mjs', title: 'sort.mjs', status: 'ok', preview: 'text' }]
      : web && !missingDelivery ? [oldFile] : undefined,
    delivery: { required: deliveryRequired, changedPaths: commandStatus ? ['success', 'removed', 'omitted'].includes(commandStatus) ? ['index.html'] : []
      : batchStatus ? batchStatus === 'committed' ? ['index.html', 'sort.mjs'] : [] : missingDelivery ? [] : pageSource ? ['vite.config.js', pageSource] : [web || checkOnly ? 'index.html' : 'sort.mjs'] },
    taskInterruption: effectiveInterruption,
    verification: missingRecord ? undefined : {
      status, command: 'npm test', exitCode: 0, attempts: 1,
      diagnosticPreview: status === 'failed' ? ['检查输出不完整，不能判定通过。'] : undefined,
    },
  };
  const previewActivity: RunActivity = { runId: 1, workspacePath: 'D:/fixture', ended: true, phase: 'done', detail: '已记录',
    startedAt: 1000, updatedAt: 2000, finishedAt: 2000, completedTools: 1, failedTools: 0, blockedTools: 0, omittedEntries: 0,
    entries: [{ id: 1, kind: 'tool', tool: 'start_process', label: '启动网页预览', phase: 'running', status: 'completed',
      startedAt: 1000, finishedAt: 2000, previewUrl: 'http://127.0.0.1:5173/',
      processHandle: trackedProcess && !historicalPreview ? fixtureProcessHandle : undefined }] };
  const messages: Message[] = hasUrl || trackedProcess ? [{ t: 'activity', activity: previewActivity }, message] : [message];
  const preview = taskPreview(messages, messages.length - 1);
  const input = { messages, index: messages.length - 1,
    workspacePath: otherWorkspace ? 'D:/other' : 'D:/fixture', archived: false, busy, draft,
    attachments: 0, references: 0, editing: false, configuring: false, queued: false };
  const verification = taskVerification(message);
  const verificationKind = verification?.status === 'not-run' ? 'verification-check' : 'verification';
  const prepare = (kind: TaskFollowupKind) => {
    if (taskFollowupReason(input, kind)) return;
    counters.prepared++;
    setDraft(taskFollowupPrompt(kind, message.taskInterruption));
  };
  return <main id="app" style={{ width: '100%', maxWidth: 760, padding: 24, margin: '0 auto', overflow: 'auto', minHeight: 0 }}>
    <h1>任务后续处理 · 合成验收</h1>
    <p>此页面只使用合成状态，不加载会话、凭据或模型配置。</p>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 20 }}>
      <button className="btn" onClick={() => { setWeb(value => !value); setScript(false); setPageSource(undefined); }}>切换网页成果</button>
      <button className="btn" onClick={() => { setScript(value => !value); setWeb(false); setPageSource(undefined); }}>切换脚本成果</button>
      {Object.entries(pageSources).map(([name, path]) => <button className="btn" key={name}
        onClick={() => { setPageSource(path); setWeb(false); setScript(false); }}>{name} 页面源文件</button>)}
      <button className="btn" onClick={() => setHasUrl(value => !value)}>切换本机运行地址</button>
      <button className="btn" onClick={() => { runtimeStatus = 'found'; setRuntimeRevision(value => value + 1); }}>模拟找到Node.js</button>
      <button className="btn" onClick={() => { runtimeStatus = 'notFound'; setRuntimeRevision(value => value + 1); }}>模拟缺少Node.js</button>
      <button className="btn" onClick={() => { runtimeStatus = 'unknown'; setRuntimeRevision(value => value + 1); }}>模拟无法确认Node.js</button>
      <button className="btn" onClick={() => { runtimeDelay = runtimeDelay ? 0 : 2500; setRuntimeRevision(value => value + 1); }}>切换Node检查延迟</button>
      <button className="btn" onClick={() => {
        if (trackedProcess) return;
        void startProcess('fixture', [], undefined, false, undefined, undefined, 'D:/fixture').then(() => {
          fixtureProcessHandle = liveProcessHandle(processSnapshot.id);
          setTrackedProcess(true); setWeb(true); setScript(false); setPageSource(undefined);
        });
      }}>接入合成预览进程</button>
      <button className="btn" onClick={() => setTerminal(value => !value)}>切换运行终端</button>
      <button className="btn" onClick={() => setShowActivity(value => !value)}>切换执行记录</button>
      <button className="btn" onClick={() => setHistoricalPreview(value => !value)}>切换历史预览记录</button>
      <button className="btn" onClick={() => { readFailure = !readFailure; setReadMode(readFailure ? '读取失败' : '正常'); }}>切换状态读取失败</button>
      <button className="btn" onClick={() => { wrongPid = !wrongPid; setReadMode(wrongPid ? 'PID错配' : '正常'); }}>切换进程身份错配</button>
      <button className="btn" onClick={() => {
        if (fixtureProcessHandle) void readLiveProcess(fixtureProcessHandle, 'D:/fixture').then(() => setProcessError(''), error => setProcessError(String(error)));
      }}>读取合成进程状态</button>
      <button className="btn" onClick={() => {
        if (trackedProcess) void stopProcess(processSnapshot.id).then(() => setProcessError(''));
      }}>停止合成预览进程</button>
      <button className="btn" onClick={() => setDraft('')}>清空草稿</button>
      <button className="btn" onClick={() => { setStatus('failed'); setMissingRecord(false); }}>检查失败</button>
      <button className="btn" onClick={() => { setStatus('passed'); setMissingRecord(false); }}>检查通过</button>
      <button className="btn" onClick={() => { setStatus('not-run'); setMissingRecord(false); }}>尚未检查</button>
      <button className="btn" onClick={() => setMissingRecord(value => !value)}>切换缺少检查记录</button>
      <button className="btn" onClick={() => setMissingDelivery(value => !value)}>切换缺少文件交付</button>
      <button className="btn" onClick={() => setDeliveryRequired(value => !value)}>切换是否要求交付</button>
      <button className="btn" onClick={() => setBusy(value => !value)}>切换任务运行状态</button>
      <button className="btn" onClick={() => setOtherWorkspace(value => !value)}>切换项目文件夹</button>
      <button className="btn" onClick={() => setInterruption('execution-limit')}>执行次数用完</button>
      <button className="btn" onClick={() => setInterruption('command-failed')}>命令未恢复</button>
      <button className="btn" onClick={() => setInterruption(taskInterruption({ rejectedCalls: 0, planIncomplete: true }))}>子任务未完成</button>
      <button className="btn" onClick={() => setInterruption(taskInterruption({ rejectedCalls: 0, planApproved: true, summaryFailure: 'Fixture summary unavailable', budgetExhausted: true }))}>最终说明失败</button>
      <button className="btn" onClick={() => setInterruption(undefined)}>清除执行中断</button>
      <button className="btn" onClick={() => setCheckOnly(value => !value)}>切换仅检查续做</button>
      <button className="btn" onClick={() => setDeleted(value => !value)}>切换已删除原文件</button>
      <button className="btn" onClick={() => setBatchStatus('committed')}>批量提交成功</button>
      <button className="btn" onClick={() => setBatchStatus('rolled_back')}>批量已回退</button>
      <button className="btn" onClick={() => setBatchStatus('recovery_required')}>批量恢复冲突</button>
      <button className="btn" onClick={() => setBatchStatus(undefined)}>清除批量状态</button>
      <button className="btn" onClick={() => setCommandStatus('success')}>命令生成文件</button>
      <button className="btn" onClick={() => setCommandStatus('failed')}>命令失败留有文件</button>
      <button className="btn" onClick={() => setCommandStatus('removed')}>命令删除文件</button>
      <button className="btn" onClick={() => setCommandStatus('partial')}>命令扫描不完整</button>
      <button className="btn" onClick={() => setCommandStatus('omitted')}>命令变更有省略</button>
      <button className="btn" onClick={() => setCommandStatus(undefined)}>清除命令状态</button>
    </div>
    {showActivity && <DevelopmentActivity activity={previewActivity} embedded />}
    {terminal && trackedProcess && fixtureProcessHandle && <ProcessTerminal handle={fixtureProcessHandle} workspace="D:/fixture" />}
    <p>进程读取模式：{readMode}；{processError}</p>
    <TaskArtifacts artifacts={message.artifacts} workspacePath={otherWorkspace ? 'D:/other' : 'D:/fixture'} hasVerificationEvidence={Boolean(message.verification)} completion={{
      previewUrl: preview?.url, previewStopped: preview?.stopped, previewUnavailable: preview?.unavailable, previewProcess: preview?.process,
      previewReason: taskFollowupReason(input, 'web-preview'), onPreparePreview: () => prepare('web-preview'),
      scriptReason: taskFollowupReason(input, 'script-run'), onPrepareScript: () => prepare('script-run'),
      deliveryMissing: taskNeedsDelivery(message), deliveryReason: taskFollowupReason(input, 'delivery'), onPrepareDelivery: () => prepare('delivery'),
      interruption: effectiveInterruption, resumeReason: taskFollowupReason(input, 'task-resume'), onPrepareResume: () => prepare('task-resume'),
      disabled: busy, undoDisabled: true, undoReason: '合成页面没有存档', onUndo() {}, onContinue() {},
    }}>
      {verification && <VerificationEvidence verification={verification} continuationReason={taskFollowupReason(input, verificationKind)} onPrepare={() => prepare(verificationKind)} />}
    </TaskArtifacts>
    <label style={{ display: 'block', marginTop: 20 }}>下一轮任务要求
      <textarea aria-label="下一轮任务要求" style={{ display: 'block', width: '100%', minHeight: 100, boxSizing: 'border-box' }}
        value={draft} onChange={event => setDraft(event.target.value)} />
    </label>
    <p>任务运行中：{busy ? '是' : '否'}；当前文件夹：{otherWorkspace ? '其他文件夹' : '原项目文件夹'}</p>
    <p>已准备 {counters.prepared} 次；网络请求 {counters.requests} 次；本机调用 {counters.nativeCalls} 次；Node.js检查 {counters.runtimeChecks} 次；意外本机调用 {counters.unexpected} 次。</p>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
