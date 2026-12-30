// ══════════════════════════════════════════════════
// 任务成果卡片：一轮任务做成了什么，以及可内嵌查看的产物
// 预览内容来自模型刚写出来的文件，默认不可信：
// HTML 预览用 sandbox iframe（空沙箱）+ 文档内 CSP 双重限制，
// 既不执行脚本也不发起外部请求。清洗掉的类别会在下方如实列出。
// ══════════════════════════════════════════════════
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CollapsibleDetails } from './CollapsibleDetails';
import { invoke } from '@tauri-apps/api/core';
import { getLoginBrowser } from '../api/browserPreference';
import { checkTaskPreview, scriptRunHint, taskPreviewAvailability, taskScriptArtifact, taskWebArtifact, type TaskPreview } from '../api/taskCompletion';
import { ResultSummaryContext } from './resultSummaryContext';
import { taskInterruptionText, type TaskInterruption } from '../api/taskOutcome';
import { artifactActionFailure, artifactFileActions, isArtifactFile, performArtifactFileAction, primaryOpenArtifact, type ArtifactFileAction } from '../api/artifactOpen';
import { groupTaskArtifacts, summarizeArtifacts, type TaskArtifact } from '../api/artifacts';
import { loadPreview, type PreviewLoad } from '../api/artifactPreview';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { ResponseMarkdown } from './ResponseMarkdown';
import { formatAttachmentSize } from '../api/attachments';
import { checkProjectNodeRuntime, checkScriptRuntime, scriptRuntimeFor, type ScriptRuntimeNotice } from '../api/scriptRuntime';
import { isWebFile, type WebBrowserTarget } from '../api/webBrowser';
import { useWebBrowser } from './useWebBrowser';
import { WebBrowserDialog } from './WebBrowserSettings';
import { GeneratedMediaPreview } from './GeneratedMediaPreview';

const STATUS_LABEL: Record<TaskArtifact['status'], string> = { ok: '成功', failed: '失败', pending: '未完成' };

export function TaskArtifacts({ artifacts, workspacePath, completion, children, hasVerificationEvidence = false, expandFiles = false, inlineGenerated = false }: {
  artifacts?: TaskArtifact[];
  workspacePath?: string;
  expandFiles?: boolean;
  inlineGenerated?: boolean;
  /** 仅在 children 实际渲染 VerificationEvidence 时传 true；metrics 等其他内容不算。 */
  hasVerificationEvidence?: boolean;
  completion?: {
    previewUrl?: string;
    previewStopped?: boolean;
    previewUnavailable?: boolean;
    previewProcess?: TaskPreview['process'];
    previewReason?: string;
    onPreparePreview?: () => void;
    scriptReason?: string;
    onPrepareScript?: () => void;
    deliveryMissing?: boolean;
    deliveryReason?: string;
    onPrepareDelivery?: () => void;
    interruption?: TaskInterruption;
    resumeReason?: string;
    onPrepareResume?: () => void;
    disabled: boolean;
    undoDisabled: boolean;
    undoReason: string;
    onUndo: () => void;
    continueReason?: string;
    onContinue: () => void;
  };
  children?: ReactNode;
}) {
  const summary = useContext(ResultSummaryContext);
  const list = useMemo(() => artifacts ?? [], [artifacts]);
  const generated = useMemo(() => list.filter(artifact => artifact.generated), [list]);
  const featuredGenerated = useMemo(() => new Set(generated.slice(0, 8).map(artifact => artifact.id)), [generated]);
  const groups = useMemo(() => groupTaskArtifacts(list.filter(artifact => !artifact.generated || !featuredGenerated.has(artifact.id))), [list, featuredGenerated]);
  const verifications = list.filter(artifact => artifact.kind === 'verification');
  const generatedLabel = (artifact: TaskArtifact) => artifact.generated?.kind === 'video' ? '视频' : artifact.generated?.kind === 'image' || artifact.generated?.kind === 'image-edit' ? '图片' : '音频';
  const [openId, setOpenId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewLoad | null>(null);
  const [loading, setLoading] = useState(false);
  // 快速切换条目时丢弃迟到的读取结果，避免预览串台到另一个文件。
  const requestRef = useRef<string | null>(null);
  const requestSequence = useRef(0);
  const videoUrlRef = useRef<string | null>(null);
  const releaseVideoUrl = () => {
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    videoUrlRef.current = null;
  };
  useEffect(() => () => { requestSequence.current++; requestRef.current = null; releaseVideoUrl(); }, []);
  useEffect(() => {
    requestSequence.current++;
    requestRef.current = null;
    releaseVideoUrl();
    setOpenId(null);
    setPreview(null);
    setLoading(false);
  }, [workspacePath]);
  useEffect(() => {
    if (openId && !list.some(artifact => artifact.id === openId && artifact.path)) {
      requestSequence.current++;
      requestRef.current = null;
      releaseVideoUrl();
      setOpenId(null);
      setPreview(null);
      setLoading(false);
    }
  }, [list, openId]);

  const [openingBusy, setOpenBusy] = useState(false);
  const openingRef = useRef(false);
  const [openNotice, setOpenNotice] = useState('');
  const primary = primaryOpenArtifact(list);
  const [fileAction, setFileAction] = useState<{ path: string; pending: boolean; notice: string } | null>(null);
  const fileActionSerial = useRef(0);
  const fileOpeningRef = useRef(false);
  const fileIdentity = useMemo(() => JSON.stringify(list.map(({ id, path, kind, status }) => [id, path, kind, status])), [list]);
  useEffect(() => {
    fileActionSerial.current++;
    fileOpeningRef.current = false;
    setFileAction(null);
    return () => { fileActionSerial.current++; };
  }, [workspacePath, fileIdentity, completion?.disabled]);
  const { url: localUrl, stopped: previewStopped, unavailable: previewUnavailable } = taskPreviewAvailability({
    url: completion?.previewUrl, stopped: completion?.previewStopped, unavailable: completion?.previewUnavailable, process: completion?.previewProcess }, workspacePath);
  const webFile = isWebFile(primary, workspacePath);
  const browserTarget: WebBrowserTarget | undefined = localUrl && workspacePath && completion?.previewProcess
    ? { kind: 'preview', url: localUrl, workspacePath, process: completion.previewProcess }
    : webFile && workspacePath ? { kind: 'file', artifact: primary!, workspacePath } : undefined;
  const webBrowser = useWebBrowser(browserTarget, Boolean(completion?.disabled), workspacePath);
  const openBusy = openingBusy || webBrowser.busy || Boolean(webBrowser.dialog);
  const canOpen = Boolean(localUrl || primary);
  const interruption = taskInterruptionText(completion?.interruption);
  const resumeLabel = completion?.interruption === 'summary-failed' ? '准备补充说明' : '准备继续原任务';
  const detailGroups = groups.filter(group => ['change', 'directory', 'deletion', 'attempt'].includes(group.kind));
  const detailCount = detailGroups.reduce((count, group) => count + group.items.length + (group.omitted ?? 0), 0);
  const detailIssues = list.filter(artifact => ['change', 'directory', 'deletion', 'attempt'].includes(artifact.kind)
    && (artifact.kind === 'attempt' || artifact.status !== 'ok')).length;
  const commands = list.filter(artifact => artifact.kind === 'command');
  const commandsWithFailures = commands.filter(artifact => artifact.status === 'failed' || /历史失败/.test(artifact.detail ?? '')).length;
  const pendingCommands = commands.filter(artifact => artifact.status === 'pending').length;
  const [runtimeNotice, setRuntimeNotice] = useState<ScriptRuntimeNotice | null>(null);
  const [projectRuntimeResult, setProjectRuntimeResult] = useState<{ identity: string; notice: ScriptRuntimeNotice } | null>(null);
  const [projectRuntimeBusy, setProjectRuntimeBusy] = useState(false);
  const [projectRuntimeInstallError, setProjectRuntimeInstallError] = useState('');
  const projectRuntimeSerial = useRef(0);
  const projectRuntimeBusyRef = useRef(false);
  const [installError, setInstallError] = useState('');
  const serial = useRef(0);
  useEffect(() => {
    serial.current++;
    openingRef.current = false;
    setOpenBusy(false);
    setOpenNotice('');
    setRuntimeNotice(null);
    setInstallError('');
    return () => { serial.current++; };
  }, [workspacePath, primary?.id, primary?.path, localUrl, completion?.previewProcess?.handle, completion?.disabled]);
  const pageSource = !localUrl && primary && taskWebArtifact(list) === primary
    && primary.preview !== 'html' && /\.(?:jsx|tsx|vue|svelte)$/i.test(primary.path ?? '') ? primary : undefined;
  const projectRuntimeIdentity = JSON.stringify([Boolean(completion), workspacePath, pageSource?.id, pageSource?.path,
    pageSource?.kind, pageSource?.status, pageSource?.preview, completion?.previewUrl, completion?.previewProcess?.handle,
    Boolean(completion?.previewStopped), Boolean(completion?.previewUnavailable), Boolean(completion?.disabled)]);
  const projectRuntimeNotice = projectRuntimeResult?.identity === projectRuntimeIdentity ? projectRuntimeResult.notice : null;
  const projectRuntimeIdentityRef = useRef(projectRuntimeIdentity);
  projectRuntimeIdentityRef.current = projectRuntimeIdentity;
  useEffect(() => {
    projectRuntimeSerial.current++;
    projectRuntimeBusyRef.current = false;
    setProjectRuntimeBusy(false);
    setProjectRuntimeResult(null);
    setProjectRuntimeInstallError('');
    return () => { projectRuntimeSerial.current++; };
  }, [projectRuntimeIdentity]);

  if (!list.length && !completion) return children ?? null;
  const showContinue = !summary || (Boolean(canOpen || detailCount) && !interruption && !completion?.deliveryMissing);
  const showActions = completion && (!summary || canOpen || !completion.undoDisabled || showContinue);

  const togglePreview = (artifact: TaskArtifact) => {
    if (!artifact.path || !artifact.preview) return;
    if (openId === artifact.id) {
      requestSequence.current++;
      requestRef.current = null;
      releaseVideoUrl();
      setOpenId(null);
      setPreview(null);
      setLoading(false);
      return;
    }
    const path = artifact.path;
    const requestId = ++requestSequence.current;
    releaseVideoUrl();
    requestRef.current = `${requestId}:${artifact.id}`;
    setOpenId(artifact.id);
    setPreview(null);
    setLoading(true);
    void loadPreview(path, workspacePath, artifact.generated).then(result => {
      if (requestRef.current !== `${requestId}:${artifact.id}`) {
        if (result.kind === 'video' && result.content) URL.revokeObjectURL(result.content);
        return;
      }
      if (result.kind === 'video' && result.content) videoUrlRef.current = result.content;
      setLoading(false);
      setPreview(result);
    });
  };

  const openFileArtifact = async (artifact: TaskArtifact, action: ArtifactFileAction) => {
    if (completion?.disabled || openingRef.current || fileOpeningRef.current || !isArtifactFile(artifact)) return;
    const policy = artifactFileActions(artifact, workspacePath);
    if (!policy[action]) return;
    const request = ++fileActionSerial.current;
    fileOpeningRef.current = true;
    setFileAction({ path: artifact.path, pending: true, notice: action === 'openWith' ? '请在 Windows 中选择用于查看此文件的应用…' : '正在打开…' });
    try {
      const outcome = await performArtifactFileAction(artifact, workspacePath, action);
      if (request !== fileActionSerial.current) return;
      setFileAction({ path: artifact.path, pending: false, notice: outcome === 'cancelled' ? '已取消选择应用。'
        : action === 'reveal' ? '已请求在资源管理器中选中文件。' : '已将文件交给本机应用。' });
    } catch {
      if (request === fileActionSerial.current) setFileAction({ path: artifact.path, pending: false, notice: artifactActionFailure(action) });
    } finally {
      if (request === fileActionSerial.current) fileOpeningRef.current = false;
    }
  };

  const renderFileActions = (artifact: TaskArtifact) => {
    if (!isArtifactFile(artifact)) return null;
    const policy = artifactFileActions(artifact, workspacePath);
    if (!policy.reveal) return <span className="hint">{policy.notice}</span>;
    const button = (action: ArtifactFileAction, label: string, description: string) => <Tooltip key={action} label={label} description={description}>
      <button type="button" className="btn" style={{ fontSize: 'var(--text-caption)', padding: '3px 6px' }}
        aria-label={`${label} ${artifact.path}`} disabled={completion?.disabled || openBusy || fileAction?.pending}
        onClick={() => void openFileArtifact(artifact, action)}>{label}</button>
    </Tooltip>;
    return <span role="group" aria-label={`本机文件操作 ${artifact.path}`} data-artifact-file-actions={artifact.id}
      style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, minWidth: 0 }}>
      {policy.default && button('default', '用默认应用打开', '点击后由 Windows 默认应用打开这个文件。')}
      {policy.openWith && button('openWith', '选择其他应用…', '打开 Windows“打开方式”窗口。源代码、HTML 和脚本请选择编辑器查看；仅在你选择后交给该应用。')}
      {button('reveal', '在文件夹中显示', '在 Windows 资源管理器中打开所在文件夹，并选中这个文件。')}
    </span>;
  };

  const primaryFilePolicy = primary ? artifactFileActions(primary, workspacePath) : undefined;
  const openDescription = localUrl || webFile ? '使用已确认的网页浏览器打开；首次使用会自动识别 Edge/Chrome 并请你确认配置。网页可能执行脚本或联网。'
    : primary?.preview && primary.preview !== 'none' ? '在对话中预览文件或查看运行说明；也可在下方选择本机应用。'
      : primaryFilePolicy?.default ? '用 Windows 默认应用打开下方列出的成果文件。'
        : '查看成果文件位置，再选择本机应用或在文件夹中显示。';
  const checkProjectRuntime = async () => {
    if (!pageSource || !completion || completion.disabled || projectRuntimeBusyRef.current) return;
    const identity = projectRuntimeIdentity;
    const request = ++projectRuntimeSerial.current;
    projectRuntimeBusyRef.current = true;
    setProjectRuntimeBusy(true);
    setProjectRuntimeResult(null);
    setProjectRuntimeInstallError('');
    try {
      const notice = await checkProjectNodeRuntime();
      if (request !== projectRuntimeSerial.current || identity !== projectRuntimeIdentityRef.current || completion.disabled) return;
      setProjectRuntimeResult({ identity, notice });
    } finally {
      if (request === projectRuntimeSerial.current) {
        projectRuntimeBusyRef.current = false;
        setProjectRuntimeBusy(false);
      }
    }
  };

  const openResult = async () => {
    if (!completion || completion.disabled || openingRef.current || fileOpeningRef.current) return;
    const request = ++serial.current;
    setOpenNotice('');
    setRuntimeNotice(null);
    setInstallError('');
    if (localUrl) {
      openingRef.current = true;
      setOpenBusy(true);
      try {
        if (!completion.previewProcess || completion.previewProcess.workspace !== workspacePath) {
          setOpenNotice('暂时无法确认网页预览是否仍在运行。请先在运行终端核对进程状态。'); return;
        }
        const status = await checkTaskPreview(completion.previewProcess);
        if (request !== serial.current) return;
        if (status !== 'running') {
          setOpenNotice(status === 'exited' ? '网页预览已停止，可以准备重新运行。' : '暂时无法确认网页预览是否仍在运行。请先在运行终端核对进程状态。');
          return;
        }
        await webBrowser.launch();
      }
      catch { if (request === serial.current) setOpenNotice(`未能打开浏览器。请确认预览服务仍在运行，再在浏览器打开：${localUrl}`); }
      finally { if (request === serial.current) { openingRef.current = false; setOpenBusy(false); } }
    } else if (primary?.path) {
      if (webFile) { await webBrowser.launch(); return; }
      const hint = scriptRunHint(primary.path);
      if (hint) {
        setOpenNotice(`${workspacePath ? `项目文件夹：${workspacePath}\n` : ''}文件：${primary.path}`);
        const runtime = scriptRuntimeFor(primary.path);
        if (!runtime) { setOpenNotice(value => `${value}\n请先预览文件，或点击“选择其他应用…”选择编辑器查看；运行脚本请通过任务流程确认。`); return; }
        openingRef.current = true;
        setOpenBusy(true);
        try {
          const notice = await checkScriptRuntime(runtime);
          if (request === serial.current) setRuntimeNotice(notice);
        } finally {
          if (request === serial.current) { openingRef.current = false; setOpenBusy(false); }
        }
      } else if (primary.preview && primary.preview !== 'none') togglePreview(primary);
      else if (primaryFilePolicy?.default) await openFileArtifact(primary, 'default');
      else setOpenNotice(primaryFilePolicy?.notice ?? `文件：${primary.path}\n请点击“选择其他应用…”选择用于查看文件的本机应用。`);
    }
  };

  return (
    <section className="task-artifacts" aria-label={completion ? '本轮结果' : '任务成果'}>
      {!summary && <div className="task-artifacts-head">
        <I name="i-doc" size={12} />
        <strong>{completion ? '交付与操作' : '任务成果'}</strong>
        <span className="task-artifacts-summary">{summarizeArtifacts(list)}</span>
      </div>}
      {generated.length > 0 && <div className="generated-results" aria-label="多模态生成成果">
        {generated.slice(0, 8).map(artifact => <div className="generated-result" key={artifact.id} data-kind={generatedLabel(artifact)}>
          <div className="generated-result-heading"><span className="generated-kind">{generatedLabel(artifact)}</span><strong>{artifact.path?.split(/[\\/]/).pop() || artifact.title}</strong><span className="generated-state">{STATUS_LABEL[artifact.status]}</span></div>
          {artifact.path && <code className="generated-result-path" title={artifact.path}>{artifact.path}</code>}
          <div className="generated-result-meta">{formatAttachmentSize(artifact.generated!.bytes)}{artifact.generated!.dimensions ? ` · ${artifact.generated!.dimensions.width} × ${artifact.generated!.dimensions.height}` : ''}{artifact.generated!.durationMs ? ` · ${(artifact.generated!.durationMs / 1000).toFixed(1)} 秒` : ''}<span className="generated-cost">{artifact.generated!.costBasis === 'configured-estimate' ? `预估 ${artifact.generated!.currency} ${artifact.generated!.cost?.toFixed(4)}（非实际账单）` : '费用未知（可能已计费）'}</span></div>
          {inlineGenerated && artifact.preview && artifact.preview !== 'none' && artifact.path && <GeneratedMediaPreview
            key={`${artifact.id}:${workspacePath}`} artifact={artifact} workspacePath={workspacePath} />}
          {!inlineGenerated && artifact.preview && artifact.preview !== 'none' && artifact.path && <Tooltip label={`预览${generatedLabel(artifact)}`} description={`查看本机文件：${artifact.path}`}>
            <button type="button" className="generated-result-open" aria-expanded={openId === artifact.id} onClick={() => togglePreview(artifact)}>{openId === artifact.id ? '收起预览' : `预览${generatedLabel(artifact)}`}</button>
          </Tooltip>}
          {(!artifact.preview || artifact.preview === 'none') && <span className="generated-result-meta">对话内暂不支持预览，可在下方选择本机应用。</span>}
          {renderFileActions(artifact)}
        </div>)}
        {generated.length > 8 && <span className="hint">另有 {generated.length - 8} 份成果，文件路径列在下方。</span>}
      </div>}
      {showActions && <div className="task-completion-actions">
        {(!summary || canOpen) && <Tooltip label="打开看看" description={canOpen ? openDescription : '本轮没有可打开的文件或本机网页地址。'}>
          <button type="button" className="btn task-artifacts-open-primary" disabled={completion.disabled || openBusy || fileAction?.pending || !canOpen} onClick={event => { if (event.detail < 2) void openResult(); }}>打开看看</button>
        </Tooltip>}
        {(!summary || !completion.undoDisabled) && <Tooltip label="撤销这次修改" description={completion.undoReason}>
          <button type="button" className="btn" disabled={completion.undoDisabled} onClick={completion.onUndo}>撤销这次修改</button>
        </Tooltip>}
        {showContinue && <Tooltip label="接着改" description={completion.continueReason || '回到输入框，告诉我还想改哪里。'}>
          <button type="button" className="btn" disabled={completion.disabled || Boolean(completion.continueReason)} onClick={completion.onContinue}>接着改</button>
        </Tooltip>}
        {browserTarget && <Tooltip label="配置网页浏览器" description="自动检测已安装的 Edge/Chrome，弹出确认后才保存。也可选择系统默认浏览器。">
          <button type="button" className="btn" disabled={completion.disabled || openBusy || fileAction?.pending} onClick={() => void webBrowser.configure()}>配置网页浏览器…</button>
        </Tooltip>}
      </div>}
      <WebBrowserDialog controller={webBrowser} />
      {webBrowser.notice && <div className="hint task-completion-notice" role="status" aria-label="网页浏览器状态">{webBrowser.notice}</div>}
      {!summary && completion?.continueReason && <div className="hint task-completion-notice" role="status" aria-label="接着改提示">{completion.continueReason}</div>}
      {summary !== 'task-resume' && completion && interruption && <div className="task-resume-next-step" role="status" aria-label="任务未完成提示">
        <p>{interruption}</p>
        {completion.onPrepareResume && <Tooltip label={resumeLabel} description={completion.resumeReason || '只填写下一轮要求，不会自动发送、执行或提高预算；发送后可能产生模型用量。'}>
          <button type="button" className="btn" disabled={completion.disabled || Boolean(completion.resumeReason)} onClick={completion.onPrepareResume}>{resumeLabel}</button>
        </Tooltip>}
        {completion.resumeReason && <p className="hint">{completion.resumeReason}</p>}
      </div>}
      {summary !== 'delivery' && completion?.deliveryMissing && <div className="task-delivery-next-step" role="status" aria-label="项目交付提示">
        <p>还没有确认满足当前要求的文件变更，当前回复不能替代项目成果。原文件仍可查看；可以准备下一轮要求，继续完成原任务。</p>
        {completion.onPrepareDelivery && <Tooltip label="准备补交成果" description={completion.deliveryReason || '只填写下一轮要求，不会自动发送或修改文件；发送后可能产生模型用量。'}>
          <button type="button" className="btn" disabled={completion.disabled || Boolean(completion.deliveryReason)} onClick={completion.onPrepareDelivery}>准备补交成果</button>
        </Tooltip>}
        {completion.deliveryReason && <p className="hint">{completion.deliveryReason}</p>}
      </div>}
      {completion && !localUrl && (taskWebArtifact(list) || previewStopped || previewUnavailable) && <div className="task-preview-next-step" role="status" aria-label="网页运行提示">
        <p>{previewStopped ? '网页预览已停止。可以准备重新运行，原项目文件和检查结果仍保留。' : previewUnavailable ? '无法确认原网页预览是否仍在运行。原文件和检查结果仍保留，可以先查看文件，或准备下一轮要求核对服务后恢复预览。' : primary?.preview === 'html'
          ? '尚未取得本轮网页的运行地址。下方预览只能查看静态布局，按钮、保存等功能需要在运行的网页中使用。'
          : '已交付页面源文件，尚未取得本轮网页的运行地址。下方预览只显示代码；可以准备下一轮要求，先确认项目的运行方式、环境和依赖。'}</p>
        {pageSource && <>
          <Tooltip label="检查 Node.js" description="只查看本机命令路径，不运行项目或安装工具。">
            <button type="button" className="btn" disabled={completion.disabled || projectRuntimeBusy} onClick={() => void checkProjectRuntime()}>
              {projectRuntimeBusy ? '正在检查 Node.js…' : '检查 Node.js'}
            </button>
          </Tooltip>
          <p className="hint">只检查本机 Node.js；不运行或安装。</p>
        </>}
        {completion.onPreparePreview && <Tooltip label="准备运行网页" description={completion.previewReason || '只填写下一轮要求，不会自动启动或发送；发送后可能产生模型用量。'}>
          <button type="button" className="btn" disabled={completion.disabled || Boolean(completion.previewReason)} onClick={completion.onPreparePreview}>准备运行网页</button>
        </Tooltip>}
        {completion.previewReason && <p className="hint">{completion.previewReason}</p>}
      </div>}
      {projectRuntimeNotice && <div className="hint task-completion-notice" role="status" aria-label="网页运行环境检查">
        <p>{projectRuntimeNotice.text}</p>
        {projectRuntimeNotice.installUrl && <Tooltip label="前往 Node.js 官网" description="只打开官方页面，由你决定是否下载安装。">
          <button type="button" className="btn" disabled={completion?.disabled} onClick={() => {
            if (completion?.disabled) return;
            const request = projectRuntimeSerial.current;
            const identity = projectRuntimeIdentity;
            const url = projectRuntimeNotice.installUrl!;
            setProjectRuntimeInstallError('');
            void invoke('open_external_https_url', { browser: getLoginBrowser(), url }).catch(() => {
              if (request === projectRuntimeSerial.current && identity === projectRuntimeIdentityRef.current) {
                setProjectRuntimeInstallError(`未能打开浏览器，请手动访问：${url}`);
              }
            });
          }}>前往 Node.js 官网</button>
        </Tooltip>}
        {projectRuntimeInstallError && <p>{projectRuntimeInstallError}</p>}
      </div>}
      {completion && !localUrl && taskScriptArtifact(list) && <div className="task-preview-next-step" role="status" aria-label="脚本运行提示">
        <p>脚本不会在这里自动运行。可以先准备下一轮要求，检查环境、输入和影响范围，再按审批流程运行；启动成功不等于检查通过。</p>
        {completion.onPrepareScript && <Tooltip label="准备运行脚本" description={completion.scriptReason || '只填写下一轮要求，不会自动发送或运行；发送后可能产生模型用量。'}>
          <button type="button" className="btn" disabled={completion.disabled || Boolean(completion.scriptReason)} onClick={completion.onPrepareScript}>准备运行脚本</button>
        </Tooltip>}
        {completion.scriptReason && <p className="hint">{completion.scriptReason}</p>}
      </div>}
      {completion && primary && isArtifactFile(primary) && <div className="task-artifacts-primary-file" style={{ display: 'grid', gap: 6, padding: '0 10px 8px', minWidth: 0 }}>
        <code className="artifact-path" title={primary.path}>文件：{primary.path}</code>
        {renderFileActions(primary)}
      </div>}
      {fileAction && <div className="hint task-completion-notice" role="status" aria-label="本机文件操作状态" aria-busy={fileAction.pending}>{fileAction.path}{'\n'}{fileAction.notice}</div>}
      {openNotice && <div className="hint task-completion-notice" role="status">{openNotice}</div>}
      {openBusy && <div className="hint task-completion-notice" role="status">正在检查或打开…</div>}
      {runtimeNotice && <div className="hint task-completion-notice" role="status" aria-label="脚本运行工具">
        <p>{runtimeNotice.text}</p>
        {runtimeNotice.installUrl && <Tooltip label={`前往 ${runtimeNotice.label} 官网`} description="只打开官方安装页面，由你决定是否下载安装。">
          <button type="button" className="btn" disabled={completion?.disabled} onClick={() => {
            if (completion?.disabled) return;
            const request = serial.current;
            const url = runtimeNotice.installUrl!;
            setInstallError('');
            void invoke('open_external_https_url', { browser: getLoginBrowser(), url }).catch(() => {
              if (request === serial.current) setInstallError(`未能打开浏览器，请手动访问：${url}`);
            });
          }}>前往 {runtimeNotice.label} 官网</button>
        </Tooltip>}
        {installError && <p>{installError}</p>}
      </div>}
      {detailGroups.length > 0 && <CollapsibleDetails className="task-artifacts-details" defaultOpen={expandFiles || detailIssues > 0} collapseLabel="收起文件列表"
        summary={<>变更文件（{detailCount} 项{detailIssues ? `，${detailIssues} 项需检查` : ''}）</>}>
        {detailGroups.map(group => {
          const items = group.items;
          if (!items.length) return null;
          return <div className={`task-artifacts-group task-artifacts-${group.kind}`} key={group.kind}>
            <div className="task-artifacts-label">{group.label}（{items.length}{group.omitted ? `，另有 ${group.omitted} 项未展示` : ''}）</div>
            <ul>
              {items.map(artifact => {
                const name = artifact.path?.split(/[\\/]/).filter(Boolean).at(-1) || artifact.title;
                const statusLabel = artifact.kind === 'attempt' ? artifact.status === 'pending' ? '未完成' : '需检查'
                  : artifact.kind === 'deletion' ? '已删除' : STATUS_LABEL[artifact.status];
                return <li key={artifact.id} className={`artifact-row ${artifact.status}`} data-kind={artifact.kind}>
                  <span className="artifact-dot" aria-hidden="true" />
                  <span className="artifact-file-meta">
                    <strong className="artifact-title" title={artifact.path || artifact.title}>{name}</strong>
                    {artifact.path && <code className="artifact-path" title={artifact.path}>{artifact.path}</code>}
                    {renderFileActions(artifact)}
                  </span>
                  {artifact.detail && <span className="artifact-detail">{artifact.detail}</span>}
                  <span className="artifact-status">{statusLabel}</span>
                  {artifact.preview && artifact.preview !== 'none' && artifact.path && <Tooltip
                    label={openId === artifact.id ? '收起预览' : '预览产物'}
                    description="在对话内安全查看文件；代码作为文本展示，不会执行。"
                    placement="left">
                    <button type="button" className="artifact-preview-btn" aria-label={`预览 ${artifact.title}`} aria-expanded={openId === artifact.id} onClick={() => togglePreview(artifact)}>
                      <I name="i-eye" size={12} />
                    </button>
                  </Tooltip>}
                </li>;
              })}
            </ul>
          </div>;
        })}
      </CollapsibleDetails>}
      {!hasVerificationEvidence && verifications.length > 0 && <div className="task-artifacts-group task-artifacts-verification">
        <div className="task-artifacts-label">验证结果</div>
        <ul>{verifications.map(artifact => <li key={artifact.id} className={`artifact-row ${artifact.status}`}>
          <span className="artifact-dot" aria-hidden="true" />
          <span className="artifact-file-meta"><strong className="artifact-title" title={artifact.title}>{artifact.title}</strong></span>
          {artifact.detail && <span className="artifact-detail">{artifact.detail}</span>}
          <span className="artifact-status">{artifact.status === 'ok' ? '通过' : artifact.status === 'failed' ? '未通过' : '待复查'}</span>
        </li>)}</ul>
      </div>}
      {children && <div className="task-artifacts-evidence">{children}</div>}
      {commands.length > 0 && <CollapsibleDetails className="task-history" collapseLabel="收起执行历史"
        summary={<>执行历史（{commands.length} 条命令{commandsWithFailures ? `，${commandsWithFailures} 条含失败` : ''}{pendingCommands ? `，${pendingCommands} 条未完成` : ''}）</>}>
        {groups.filter(group => group.kind === 'command').map(group => <div className="task-artifacts-group" key={group.kind}>
          <ul>
            {group.items.map(artifact => <li key={artifact.id} className={`artifact-row ${artifact.status}`} data-kind={artifact.kind}>
              <span className="artifact-dot" aria-hidden="true" />
              <span className="artifact-file-meta"><strong className="artifact-title" title={artifact.title}>{artifact.title}</strong></span>
              {artifact.detail && <span className="artifact-detail">{artifact.detail}</span>}
              <span className="artifact-status">{STATUS_LABEL[artifact.status]}</span>
            </li>)}
          </ul>
        </div>)}
      </CollapsibleDetails>}
      {openId && <div className="task-artifacts-preview">
        {loading && <div className="hint">正在读取产物…</div>}
        {!loading && preview && !preview.ok && <div className="hint">无法预览：{preview.reason}</div>}
        {!loading && preview?.ok && preview.kind === 'html' && <iframe className="artifact-preview-frame" title="产物预览" sandbox="" srcDoc={preview.content} />}
        {!loading && preview?.ok && preview.kind === 'markdown' && <div className="artifact-preview-markdown"><ResponseMarkdown text={preview.content ?? ''} /></div>}
        {!loading && preview?.ok && preview.kind === 'text' && <pre className="artifact-preview-text">{preview.content}</pre>}
        {!loading && preview?.ok && preview.kind === 'image' && preview.html && <iframe className="artifact-preview-frame" title="净化后的SVG预览" sandbox="" srcDoc={preview.html} />}
        {!loading && preview?.ok && preview.kind === 'image' && !preview.html && <img className="artifact-preview-image" src={preview.content} alt="生成图片产物" onError={() => setPreview({ ok: false, kind: 'image', reason: '图片无法解码，请检查原文件' })} />}
        {!loading && preview?.ok && preview.kind === 'audio' && <audio controls preload="metadata" src={preview.content} aria-label="音频产物预览" onError={() => setPreview({ ok: false, kind: 'audio', reason: '音频无法解码，请检查原文件' })} />}
        {!loading && preview?.ok && preview.kind === 'video' && <video className="artifact-preview-video" controls preload="metadata" src={preview.content} aria-label="生成视频预览" onError={() => { releaseVideoUrl(); setPreview({ ok: false, kind: 'video', reason: '视频无法解码或播放，请检查原文件' }); }} />}
        {!loading && preview?.ok && preview.notice && <div className="hint">{preview.notice}</div>}
        {!loading && preview?.ok && (preview.removed?.length ?? 0) > 0 && <div className="hint">为安全起见，预览已移除：{preview.removed!.join('、')}</div>}
      </div>}
    </section>
  );
}
