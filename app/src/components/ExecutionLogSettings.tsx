import { useCallback, useEffect, useRef, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { FileDown, FileText, RefreshCw } from 'lucide-react';
import { configureExecutionLog, exportExecutionLogs, getExecutionLogStatus, subscribeExecutionLog, type ExecutionLogStatus } from '../api/executionLog';
import { Tooltip } from './Tooltip';
import { HelpDetails } from './HelpDetails';
import { DiagnosticsSection } from './DiagnosticsSection';
import { useDialogFocus } from './useDialogFocus';
import './execution-log.css';

const size = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1) + ' MiB';
const displayError = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);

export function ExecutionLogSettings({ productVersion, initialStatus, firstRun = false, onConfigured }: {
  productVersion: string; initialStatus?: ExecutionLogStatus; firstRun?: boolean; onConfigured?: () => void;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [directory, setDirectory] = useState(initialStatus?.directory || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const value = await getExecutionLogStatus();
      setStatus(value);
      setDirectory(current => !current || current === status?.directory ? value.directory : current);
      setError('');
    }
    catch { setError('无法读取日志状态，请重试；当前任务不受影响。'); }
    finally { setBusy(false); }
  }, [status?.directory]);
  useEffect(() => {
    if (initialStatus) return;
    let active = true;
    void getExecutionLogStatus().then(value => {
      if (active) { setStatus(value); setDirectory(value.directory); setError(''); }
    }).catch(() => { if (active) setError('无法读取日志状态，请重试；当前任务不受影响。'); });
    return () => { active = false; };
  }, [initialStatus]);
  const choose = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const selected = await open({ directory: true, multiple: false, title: '选择执行日志保存目录', defaultPath: directory || undefined });
      if (typeof selected === 'string') setDirectory(selected);
    } catch { setError('文件夹选择失败，请重试或使用默认目录。'); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await configureExecutionLog(directory);
      setStatus(result); setDirectory(result.directory);
      if (!result.active) setError(result.lastError || '设置已保存，但日志尚未成功写入，请更换目录。');
      else { setMessage('日志目录已保存；旧目录里的日志不会自动移动或删除。'); onConfigured?.(); }
    } catch (failure) { setError('日志目录未保存：' + displayError(failure)); }
    finally { setBusy(false); }
  };
  const exportZip = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const target = await save({ title: '导出脱敏执行日志包', defaultPath: 'CodeGhost-执行日志-' + Date.now() + '.zip', filters: [{ name: 'ZIP 日志包', extensions: ['zip'] }] });
      if (!target) return;
      const result = await exportExecutionLogs(target, productVersion);
      setMessage('日志包已保存到 ' + target + '，共 ' + result.fileCount + ' 个日志文件、' + result.eventCount + ' 条记录。'
        + (result.skippedRecords ? '另有 ' + result.skippedRecords + ' 条无效记录/异常文件未打包，请在反馈中说明。' : '')
        + '请检查后手动发送，不会自动上传。');
      const latest = await getExecutionLogStatus(); setStatus(latest);
    } catch (failure) { setError('日志导出未完成：' + displayError(failure)); }
    finally { setBusy(false); }
  };
  const directoryControls = <>
    <label className="execution-log-path">日志保存目录<input aria-label="日志保存目录" value={directory} readOnly placeholder="正在读取默认目录…" /></label>
    <div className="execution-log-actions">
      <Tooltip label="选择日志文件夹" description="选择本地可写目录；确认保存后才会切换。"><button className="btn" type="button" disabled={busy} onClick={() => void choose()}>选择文件夹</button></Tooltip>
      <Tooltip label="使用默认日志目录" description="使用当前 Windows 用户目录下的 CodeGhost/log；不依赖程序解压或项目目录。"><button className="btn" type="button" disabled={busy || !status} onClick={() => { setDirectory(status!.defaultDirectory); setMessage(''); setError(''); }}>使用默认目录</button></Tooltip>
      <Tooltip label={firstRun ? '确认日志目录并继续' : '保存日志目录'} description="检查可写权限后保存；日志目录切换不搬动或删除旧目录内容。"><button className="btn primary" type="button" disabled={busy || !directory} onClick={() => void apply()}>{busy ? '处理中…' : firstRun ? '使用此目录并继续' : '保存日志目录'}</button></Tooltip>
    </div>
  </>;
  const content = <>
    {status && <p className={'execution-log-health text-sm ' + (status.active ? '' : 'failed')} role="status">{status.active ? '正在本地记录' : '日志记录暂不可用'} · {status.fileCount} 个文件 · {size(status.totalBytes)}
      {!!status.droppedEvents && <span> · {status.droppedEvents} 条记录未确认保存</span>}</p>}
    {status?.lastError && <p className="execution-log-error" role="alert">{status.lastError}</p>}
    {firstRun ? directoryControls : <HelpDetails label="日志目录">{directoryControls}</HelpDetails>}
    <HelpDetails label="记录内容与保留规则"><p className="execution-log-help">{status ? '按天或单文件 2 MiB 轮转，保留最近 ' + status.retentionDays + ' 天，最多 ' + size(status.maxTotalBytes) + '。' : '自动轮转并限制日志保留时间和大小。'}仅清理 CodeGhost 自己创建的受管日志，其他文件不处理。</p>
    <p className="execution-log-help">包含操作名称、开始/结束状态、耗时、接口协议、HTTP 状态码和错误分类。供应商、模型和会话使用本次运行编号；不保存密钥、提示词、源码、命令参数、项目路径或请求/响应正文。日志仅保存在本机，不会自动上传。</p></HelpDetails>
    {firstRun && <p className="execution-log-help">只需确认一次，以后可在设置中更改或导出。</p>}
    {error && <p className="execution-log-error" role="alert">{error}</p>}
    {message && <p className="execution-log-message" role="status">{message}</p>}
  </>;
  return firstRun ? <section className="execution-log-settings" aria-label="执行日志">{content}</section> :
    <DiagnosticsSection title="执行日志" icon={FileText} actions={<>
      <Tooltip label="刷新日志状态"><button className="btn ghost" type="button" aria-label="刷新日志状态" disabled={busy} onClick={() => void refresh()}><RefreshCw size={16} strokeWidth={1.5} /></button></Tooltip>
      <button className="btn" type="button" disabled={busy || !status} onClick={() => void exportZip()}><FileDown size={16} strokeWidth={1.5} />导出日志 ZIP</button>
    </>}>{content}</DiagnosticsSection>;
}

function FirstRunLogDialog({ status, onDone, onDefer }: { status: ExecutionLogStatus; onDone: () => void; onDefer: () => void }) {
  const ref = useDialogFocus<HTMLDivElement>(true, onDefer);
  return <div className="execution-log-backdrop"><div className="modal execution-log-dialog" ref={ref} role="dialog" aria-modal="true" aria-labelledby="execution-log-first-title" tabIndex={-1}>
    <div className="modal-head"><h2 id="execution-log-first-title">选择执行日志保存位置</h2></div>
    <div className="modal-body"><p>出错时可导出日志帮助排查。选择目录或使用默认位置。</p>
      <ExecutionLogSettings productVersion="unknown" initialStatus={status} firstRun onConfigured={onDone} />
      <Tooltip label="稍后设置日志目录" description="本次先继续使用平台；未确认的默认日志位置下次启动仍会提醒。"><button className="btn" type="button" onClick={onDefer}>稍后设置，先继续</button></Tooltip>
    </div>
  </div></div>;
}

export function ExecutionLogNotice({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [status, setStatus] = useState<ExecutionLogStatus>();
  const [firstRunRequired, setFirstRunRequired] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const refresh = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    let active = true;
    let running = false;
    let queued = false;
    const update = () => {
      if (!active) return;
      if (running) { queued = true; return; }
      running = true;
      void getExecutionLogStatus().then(value => {
        if (!active) return;
        setStatus(value); setUnavailable(false);
        if (value.active) setDismissed(false);
        if (!value.configured) setFirstRunRequired(true);
      }).catch(() => { if (active) setUnavailable(true); }).finally(() => {
        running = false;
        if (queued && active) { queued = false; update(); }
      });
    };
    refresh.current = update;
    update();
    const unsubscribe = subscribeExecutionLog(update);
    const interval = setInterval(update, 30000);
    return () => { active = false; refresh.current = () => undefined; clearInterval(interval); unsubscribe(); };
  }, []);
  return <>
    {!dismissed && (unavailable || status?.active === false) && <div className="execution-log-notice" role="status"><span>日志暂不可用，部分操作可能未记录。</span>
      <Tooltip label="检查日志设置" description="部分操作可能没有记录。进入帮助与诊断检查目录权限、空间或更换可写目录。"><button type="button" className="btn" onClick={onOpenSettings}>检查设置</button></Tooltip>
      <button type="button" className="btn execution-log-dismiss" aria-label="暂时关闭日志提示" onClick={() => setDismissed(true)}>关闭</button></div>}
    {status && firstRunRequired && !deferred && <FirstRunLogDialog status={status} onDone={() => { setFirstRunRequired(false); setDeferred(true); refresh.current(); }} onDefer={() => setDeferred(true)} />}
  </>;
}
