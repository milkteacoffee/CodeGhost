import { useEffect, useRef, useState } from 'react';
import { controlLiveProcess, readLiveProcess, type ProcessSnapshot } from '../api/processes';
import type { ProcessOutputCursor } from '../api/processOutput';
import './process-terminal.css';
import { Tooltip } from './Tooltip';
import { HelpDetails } from './HelpDetails';
import { I } from './Icons';

// 日志视图，不解释 ANSI/OSC 指令，也不把进程输出当 HTML 或超链接执行。
function plainOutput(text: string): string {
  return text.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}
const DISPLAY_LIMIT = 64 * 1024;

export function ProcessTerminal({ handle, workspace }: { handle: string; workspace: string }) {
  const [connected, setConnected] = useState(true);
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<ProcessSnapshot>();
  const [output, setOutput] = useState({ stdout: '', stderr: '' });
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [follow, setFollow] = useState(true);
  const viewport = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const acting = useRef(false);

  useEffect(() => {
    const token = ++generation.current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;
    let cursor: ProcessOutputCursor | undefined;
    let terminalReads = 0;
    const alive = () => !disposed && token === generation.current;
    async function poll() {
      if (!alive() || !connected || document.hidden || pending) return;
      pending = true;
      try {
        const delta = await readLiveProcess(handle, workspace, cursor);
        if (!alive()) return;
        setSnapshot(delta.snapshot);
        setError('');
        // 展示只保留当前完整快照的尾窗，独立于模型游标；不累积未设上限的 DOM 日志。
        setOutput({ stdout: plainOutput(delta.snapshot.stdout.slice(-DISPLAY_LIMIT)), stderr: plainOutput(delta.snapshot.stderr.slice(-DISPLAY_LIMIT)) });
        const clipped = delta.snapshot.stdout.length > DISPLAY_LIMIT || delta.snapshot.stderr.length > DISPLAY_LIMIT;
        if (delta.reset || clipped) setNote(clipped ? '仅展示各输出流最近 64K 字符；早期内容可能已被缓冲淘汰。' : '输出连续性无法确认，已替换为当前缓冲窗口；可能存在日志缺口。');
        cursor = clipped ? undefined : delta.cursor;
        terminalReads = delta.snapshot.running ? 0 : terminalReads + 1;
        // 退出后再读两次接收管道尾部；仍可手动刷新，不假定退出即输出收集完成。
        if (terminalReads < 3) timer = setTimeout(poll, 800);
      } catch (reason) {
        if (alive()) { setError(String(reason)); setConnected(false); }
      } finally { pending = false; }
    }
    const visibility = () => { if (timer) clearTimeout(timer); if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', visibility);
    if (connected) void poll();
    return () => { disposed = true; generation.current++; if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', visibility); };
  }, [handle, workspace, connected, revision]);

  useEffect(() => {
    if (follow && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [output, follow]);

  async function act(action: 'input' | 'stop') {
    if (acting.current || !connected || !snapshot?.running) return;
    acting.current = true;
    const token = generation.current;
    setBusy(true); setError('');
    try {
      await controlLiveProcess(handle, workspace, action, input, () => token === generation.current);
      if (token !== generation.current) return;
      if (action === 'input') setInput('');
      setConfirmStop(false);
      setRevision(value => value + 1);
    } catch (reason) {
      if (token === generation.current) { setError(`操作未确认成功，不会自动重试：${String(reason)}`); setConnected(false); }
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }
  const available = connected && snapshot?.running && !busy;
  return <section className="process-terminal" aria-label="交互终端">
    <header><strong>运行终端</strong><span role="status">{!connected ? '连接已断开' : !snapshot ? '正在连接' : snapshot.running ? '运行中' : `已退出 · 退出码 ${snapshot.exit_code ?? '未知'}`}</span>
      <Tooltip label={connected ? '断开查看' : '重新连接'} description="仅暂停读取，不停止后台进程；重连不会重新执行命令。操作执行中请等待结果。"><button type="button" aria-label={connected ? '断开查看' : '重新连接'} disabled={busy} onClick={() => { setConnected(value => !value); setConfirmStop(false); }}><I name={connected ? 'i-eye' : 'i-refresh'} size={16} /></button></Tooltip>
      <Tooltip label="刷新输出" description="重新读取当前缓冲，不重启进程。断开连接或操作执行中不可刷新。"><button type="button" aria-label="刷新输出" disabled={!connected || busy} onClick={() => setRevision(value => value + 1)}><I name="i-refresh" size={16} /></button></Tooltip>
    </header>
    <HelpDetails label="终端信息"><div className="process-terminal-meta">本机进程 · 托管终端不经过命令沙箱</div>
    {snapshot && <div className="process-terminal-meta">{snapshot.pty ? 'PTY' : '托管进程'} · {snapshot.id} · PID {snapshot.pid} · 日志式终端（不支持全屏 TUI）</div>}</HelpDetails>
    <div ref={viewport} className="process-terminal-output" tabIndex={0} aria-label="终端输出" onScroll={() => { const el = viewport.current; if (el) setFollow(el.scrollHeight - el.clientHeight - el.scrollTop < 16); }}>
      <pre>{output.stdout || (!output.stderr ? '等待进程输出…' : '')}</pre>
      {output.stderr && <><span className="process-terminal-error-label">标准错误（单独显示，不代表真实交错顺序）</span><pre>{output.stderr}</pre></>}
    </div>
    {!follow && <Tooltip label="跟随最新输出" description="滚动到最新日志并恢复自动跟随。"><button type="button" onClick={() => setFollow(true)}>跟随最新输出</button></Tooltip>}
    {note && <p className="process-terminal-note">{note}</p>}
    {error && <p role="alert">{error}</p>}
    <form onSubmit={event => { event.preventDefault(); void act('input'); }}>
      <input aria-label="终端输入" value={input} maxLength={8192} disabled={!available} autoComplete="off" spellCheck={false} placeholder="输入后发送一行；可能执行命令" onChange={event => setInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault(); }} />
      <Tooltip label="发送输入" description="将当前内容连同换行发送给进程；不会存入对话或自动重试。仅连接中的运行进程可接收输入。"><button type="submit" disabled={!available}>发送输入</button></Tooltip>
      <Tooltip label="停止进程" description="停止可能中断未完成的工作，需要再次确认。仅连接中的运行进程可停止。"><button type="button" disabled={!available} onClick={() => setConfirmStop(true)}>停止进程</button></Tooltip>
    </form>
    {confirmStop && <div className="process-terminal-confirm" role="group" aria-label="确认停止进程"><span>停止可能中断正在写入的工作。确认停止此进程？</span><Tooltip label="确认停止" description="终止此进程，不自动撤销已经发生的文件写入；正在操作时请等待结果。"><button type="button" disabled={busy} onClick={() => void act('stop')}>确认停止</button></Tooltip><Tooltip label="取消停止" description="取消本次停止请求，进程继续运行。"><button type="button" disabled={busy} onClick={() => setConfirmStop(false)}>取消</button></Tooltip></div>}
    <p className="process-terminal-note">输入可能改变工作区；收起面板不会停止进程。</p><HelpDetails label="终端操作说明"><p>输入由你直接发送，可能改变工作区；不作为 Agent 审批授权。收起面板不会停止进程，应用重启后不恢复控制。</p></HelpDetails>
  </section>;
}
