import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { appUpdate } from '../api/appUpdate';
import { backgroundWork } from '../api/backgroundWork';
import { OPEN_BACKGROUND_MANAGER, stopBackgroundProcess } from '../api/backgroundActivity';
import { refreshLiveProcesses } from '../api/processes';
import { useAppDispatch, useAppSnapshot } from '../store/store';
import { useBackgroundStatus } from './useBackgroundStatus';
import { useDialogFocus } from './useDialogFocus';
import { ProcessTerminal } from './ProcessTerminal';
import { ProcessServiceCheck } from './ProcessServiceCheck';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { HelpDetails } from './HelpDetails';
import { backgroundProcessLabel, backgroundWorkspaceLabel } from '../lib/backgroundPresentation';
import './background-manager.css';

type StopTarget = { kind: 'task'; id: string; title: string } | { kind: 'process'; handle: string; workspace: string; title: string };

export function BackgroundManager() {
  const { tasks, processes, running, refresh } = useBackgroundStatus();
  const update = useSyncExternalStore(appUpdate.subscribe, appUpdate.getSnapshot);
  const dispatch = useAppDispatch();
  const getState = useAppSnapshot();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<StopTarget>();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [terminal, setTerminal] = useState('');
  const [service, setService] = useState('');
  const [details, setDetails] = useState('');
  const acting = useRef(false);
  const close = () => { setOpen(false); setTarget(undefined); };
  const dialog = useDialogFocus<HTMLDivElement>(open, close);
  const count = tasks.work.length + running.length;

  useEffect(() => {
    const show = () => { setOpen(true); setError(''); };
    window.addEventListener(OPEN_BACKGROUND_MANAGER, show);
    return () => window.removeEventListener(OPEN_BACKGROUND_MANAGER, show);
  }, []);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;
    const poll = () => {
      if (disposed || document.hidden || pending) { return; }
      if (timer) { clearTimeout(timer); }
      pending = true;
      void refreshLiveProcesses().catch(() => undefined).finally(() => {
        pending = false;
        if (!disposed && running.length > 0) { timer = setTimeout(poll, 3000); }
      });
    };
    if (open || running.length > 0 || update.status === 'ready') { poll(); }
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      disposed = true;
      if (timer) { clearTimeout(timer); }
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [open, running.length, update.status]);

  const stop = async () => {
    if (!target || acting.current) { return; }
    acting.current = true; setStopping(true); setError('');
    try {
      if (target.kind === 'task') { backgroundWork.stop(target.id); }
      else { await stopBackgroundProcess(target.handle, target.workspace); }
      setTarget(undefined);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '停止未确认，请刷新状态后重试'); }
    finally { acting.current = false; setStopping(false); }
  };
  const locate = (sessionId: string) => {
    const state = getState();
    if (!state.sessions.work.some(session => session.id === sessionId)) { setError('会话尚在准备或已不存在，请等待任务收尾'); return; }
    dispatch({ type: 'SET', payload: { mode: 'work', sessionId, modalSettings: false, activeFile: 0, chips: null } });
    close();
  };
  const finished = processes.filter(process => process.exited);

  const processCard = (process: (typeof processes)[number]) => {
    const label = backgroundProcessLabel(process.command);
    const detailId = 'background-detail-' + process.handle;
    const isWarning = process.exited && process.exitCode !== null && process.exitCode !== 0;
    return <article className="background-process" key={process.handle} data-state={process.exited ? isWarning ? 'warning' : 'exited' : 'running'}>
      <div className="background-row">
        <div className="background-item-icon"><I name={process.pty ? 'i-terminal' : 'i-process'} size={21} /></div>
        <div className="background-row-info"><strong>{label.title}</strong><span>{label.runtime}<span aria-hidden="true"> · </span>{backgroundWorkspaceLabel(process.cwd || process.workspace)}</span></div>
        <Tooltip label={process.exited ? '进程已退出' : '进程运行中'} description={process.exited ? '退出码 ' + (process.exitCode ?? '未知') + '；日志和启动信息仍可查看。' : '进程存在不代表服务就绪，请使用服务验证检测本机地址。'}>
          <span className="background-state" tabIndex={0}><span className="background-state-dot" />{process.exited ? isWarning ? '异常退出' : '已退出' : '运行中'}</span>
        </Tooltip>
        <div className="background-actions">
          <Tooltip label={terminal === process.handle ? '收起输出' : '查看输出'}><button className="background-icon-btn" type="button" aria-label={terminal === process.handle ? '收起输出' : '查看输出'} aria-expanded={terminal === process.handle} onClick={() => setTerminal(terminal === process.handle ? '' : process.handle)}><I name="i-doc" size={17} /></button></Tooltip>
          {!process.exited && <Tooltip label={service === process.handle ? '收起验证' : '服务验证'} description="检测本机服务是否响应，不会仅凭进程存在标记为就绪。"><button className="background-icon-btn" type="button" aria-label={service === process.handle ? '收起验证' : '服务验证'} aria-expanded={service === process.handle} onClick={() => setService(service === process.handle ? '' : process.handle)}><I name="i-service-check" size={18} /></button></Tooltip>}
          <Tooltip label={details === process.handle ? '收起进程详情' : '进程详情'} description="查看记录的启动命令、目录、PID 与退出码。"><button className="background-icon-btn" type="button" aria-label={details === process.handle ? '收起进程详情' : '进程详情'} aria-expanded={details === process.handle} aria-controls={details === process.handle ? detailId : undefined} onClick={() => setDetails(details === process.handle ? '' : process.handle)}><I name="i-info" size={17} /></button></Tooltip>
          {!process.exited && <Tooltip label="停止进程" description="需要确认；可能中断写入和服务连接。"><button className="background-icon-btn danger" type="button" aria-label="停止进程" disabled={tasks.updating} onClick={() => setTarget({ kind: 'process', handle: process.handle, workspace: process.workspace, title: label.title + ' · PID ' + process.pid })}><I name="i-stop" size={17} /></button></Tooltip>}
        </div>
      </div>
      {details === process.handle && <dl id={detailId} className="background-process-details">
        <div><dt>启动命令</dt><dd><code>{process.command}</code></dd></div>
        <div><dt>工作目录</dt><dd><code>{process.cwd || process.workspace}</code></dd></div>
        {process.cwd && process.cwd !== process.workspace && <div><dt>所属工作区</dt><dd><code>{process.workspace}</code></dd></div>}
        <div className="background-detail-meta"><div><dt>PID</dt><dd>{process.pid}</dd></div><div><dt>终端</dt><dd>{process.pty ? '交互终端' : '托管进程'}</dd></div><div><dt>启动时间</dt><dd>{new Date(process.startedAt).toLocaleString('zh-CN', { hour12: false })}</dd></div>{process.exited && <div><dt>退出码</dt><dd>{process.exitCode ?? '未知'}</dd></div>}</div>
      </dl>}
      {service === process.handle && <ProcessServiceCheck key={process.handle} handle={process.handle} workspace={process.workspace} />}
      {terminal === process.handle && <ProcessTerminal key={process.handle} handle={process.handle} workspace={process.workspace} />}
    </article>;
  };

  return <>
    <Tooltip label="后台运行管理" description={`查看任务和服务，当前 ${count} 项运行中。`} placement="bottom"><button type="button" className="icon-btn background-trigger" aria-label="后台运行管理" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(true); setError(''); }}>
      <I name="i-process" size={14} /><span>后台</span>{count > 0 && <b className="active">{count}</b>}
    </button></Tooltip>
    {open && createPortal(<div className="background-overlay" onClick={event => { if (event.target === event.currentTarget) { close(); } }}>
      <div ref={dialog} className="background-manager" role="dialog" aria-modal="true" aria-labelledby="background-manager-title" tabIndex={-1}>
        <header className="background-heading"><div className="background-heading-title"><span className="background-heading-icon"><I name="i-process" size={23} /></span><h2 id="background-manager-title">后台运行</h2></div>
          <div className="background-actions"><Tooltip label="管理说明" description="仅管理本次 CodeGhost 启动的任务和进程，不会关闭其他软件。停止任务后，已启动的服务可能仍需单独停止；内部组件随应用退出清理，不单独阻塞更新。历史会话状态不会单独阻止更新。"><button className="background-icon-btn" type="button" aria-label="管理说明"><I name="i-info" size={18} /></button></Tooltip><Tooltip label="刷新状态"><button className="background-icon-btn" type="button" aria-label="刷新状态" disabled={refresh.checking} onClick={() => { void refreshLiveProcesses().catch(() => undefined); }}><I name="i-refresh" size={18} /></button></Tooltip><Tooltip label="关闭后台运行管理" shortcut="Esc"><button className="background-icon-btn" type="button" aria-label="关闭后台运行管理" onClick={close}><I name="i-x" size={18} /></button></Tooltip></div>
        </header>
        <div className="background-overview" aria-label="后台运行概览"><div><I name="i-zap" size={16} /><strong>{tasks.work.length}</strong><span>任务执行中</span></div><div data-active={running.length > 0}><I name="i-process" size={16} /><strong>{running.length}</strong><span>进程运行中</span></div><div><I name="i-clock" size={16} /><strong>{finished.length}</strong><span>已退出</span></div></div>
        <div className="background-content">
          {refresh.error && <p className="background-error" role="alert">{refresh.error}</p>}
          {error && <p className="background-error" role="alert">{error}</p>}
          {target && <section className="background-confirm" role="group" aria-label="确认停止后台运行"><strong>停止「{target.title}」？</strong><p>可能中断正在写入的文件或服务连接。任务会等待安全收尾；进程将停止其托管进程树，不会回滚已完成的修改。</p><div className="background-actions"><button className="btn" type="button" disabled={stopping} onClick={() => setTarget(undefined)}>取消</button><button className="btn danger" type="button" disabled={stopping} onClick={() => void stop()}>{stopping ? '正在停止…' : '确认停止'}</button></div></section>}
          <section className="background-section" aria-label="运行中的任务"><h3><I name="i-zap" size={15} />运行中的任务<span>{tasks.work.length}</span></h3>
            {!tasks.work.length && <p className="background-empty"><I name="i-check" size={16} />当前没有运行中的任务。</p>}
            {tasks.work.map(task => <article className="background-task" key={task.id}>
              <div className="background-row"><div className="background-item-icon"><I name={task.kind === 'generation' ? 'i-image' : task.kind === 'scheduled' ? 'i-clock' : task.kind === 'process-start' ? 'i-process' : 'i-chat'} size={21} /></div>
                <div className="background-row-info"><strong>{task.title}</strong><span>{task.kind === 'generation' ? '素材生成' : task.kind === 'scheduled' ? '定时任务' : task.kind === 'process-start' ? '进程启动' : '对话任务'} · {backgroundWorkspaceLabel(task.workspacePath || '')}</span></div>
                <span className="background-state"><span className="background-state-dot" />{task.stopping ? '等待收尾' : '执行中'}</span>
                <div className="background-actions">{task.sessionId && <Tooltip label="查看会话"><button className="background-icon-btn" type="button" aria-label="查看会话" onClick={() => locate(task.sessionId!)}><I name="i-chat" size={17} /></button></Tooltip>}<Tooltip label={task.stopping ? '等待收尾' : '停止任务'} description={task.stopping ? '停止请求已发送，等待执行器安全结束。' : '需要确认，不会自动回滚已经完成的修改。'}><button className="background-icon-btn danger" type="button" aria-label={task.stopping ? '等待收尾' : '停止任务'} disabled={task.stopping || tasks.updating} onClick={() => setTarget({ kind: 'task', id: task.id, title: task.title })}><I name={task.stopping ? 'i-clock' : 'i-stop'} size={17} /></button></Tooltip></div>
              </div>
              {task.workspacePath && <HelpDetails label="任务详情"><code>{task.workspacePath}</code></HelpDetails>}
            </article>)}
          </section>
          <section className="background-section" aria-label="平台托管进程"><h3><I name="i-process" size={15} />平台托管进程<span>{running.length}</span></h3>
            {!running.length && <p className="background-empty"><I name="i-check" size={16} />{finished.length ? '当前没有运行中的后台进程。' : '当前没有本次平台启动的后台进程。'}</p>}
            {running.map(processCard)}
          </section>
          {finished.length > 0 && <details className="background-history"><summary><I name="i-clock" size={15} /><span>已退出进程</span><b>{finished.length}</b><I name="i-chev-d" size={13} /></summary><div>{finished.slice(0, 20).map(processCard)}</div>{finished.length > 20 && <p className="background-empty">仅展示最近 20 个已退出进程。</p>}</details>}
        </div>
        <footer className="background-footer" data-warning={Boolean(refresh.error)}><I name={refresh.error ? 'i-info' : count ? 'i-clock' : 'i-check'} size={15} /><span>{refresh.error ? '状态刷新失败，请重试；不会强制结束未知进程。' : count ? '停止运行项后可更新；下载不影响当前工作。' : '后台已空闲，可以返回更新。'}</span></footer>
      </div>
    </div>, document.getElementById('app') || document.body)}
  </>;
}
